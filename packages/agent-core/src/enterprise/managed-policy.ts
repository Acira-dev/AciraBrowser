// SPDX-License-Identifier: AGPL-3.0-only
// ENTERPRISE control 2: rules an organisation sets and users cannot loosen.
//
// A managed policy is ONE JSON file that an IT tool writes to a machine-wide location (docs/agent/ENTERPRISE_CONTROLS.md lists the folder on each OS). Acira reads it at start and whenever it
// changes. What it says wins over the person's own settings: for a verdict the STRICTER of (managed, user) applies, a managed value is shown locked in Settings, and a file that cannot be
// trusted fails CLOSED (the agent is off, with a plain message) when the policy is `strict`, otherwise the last good policy stays (after a restart there is none: no rules apply).
// A file that was DELETED: a plain policy ends. A strict one, or one with a signing key beside it, switches the agent off for as long as this Acira runs, until the file is back; after a restart "no file" is "no policy"
// (also with a forgotten key file), unless the marker `managed-policy.strict` stands beside it.
//
// Honest limits: the file is only as trustworthy as the folder it is in. On Windows the machine folder must be writable by administrators only, on macOS / Linux by root only; Acira says so
// in its status when it can see the folder is not (POSIX owner / mode). An optional detached Ed25519 / RSA / EC signature (`managed-policy.json.sig`, base64) checked with a public key the
// administrator deploys next to it (`managed-policy.pub`, PEM) makes sure that with a public key present an unsigned or wrongly signed file is never used. It does NOT replace the folder's protection:
// whoever can write there can delete the policy, the key and the marker. On Windows the folder is not checked, so nothing is said there.
//
// Pure parsing and merging here; the service reads files and watches the folder with an event, never a timer loop, and stops when disposed (the agent is switched off).

import { createHash, createPublicKey, verify as cryptoVerify } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { ActionClass, Posture } from '../contracts'

export const MANAGED_SCHEMA_VERSION = 1

export const ACTION_CLASSES = [
  'read', 'navigate', 'nav_new_origin', 'nav_with_data', 'input_text', 'select', 'click', 'submit_form', 'send_message', 'post_public', 'purchase', 'subscribe', 'transfer', 'delete', 'account_change',
  'oauth_consent', 'file_upload', 'file_download', 'credential_entry', 'payment_entry', 'credential_fill', 'card_fill', 'account_switch', 'dialog_accept', 'tab_open', 'connector_read', 'connector_write',
  'private_network', 'blocked_scheme', 'legal_assent', 'mail_code_fill', 'unknown', 'cart_add',
] as const satisfies readonly ActionClass[]

export const POSTURES = ['read_only', 'ask_first', 'skip_confirmations'] as const satisfies readonly Posture[]
const POSTURE_RANK: Record<Posture, number> = { read_only: 0, ask_first: 1, skip_confirmations: 2 }
export const MASK_CATEGORIES = ['cards', 'ibans', 'national', 'keys', 'emails', 'phones'] as const
export type MaskCategoryId = (typeof MASK_CATEGORIES)[number]

export interface ManagedLimits {
  /** Actions the agent takes in one minute (all its helpers together). */
  actionsPerMinute?: number
  actionsPerTask?: number
  sitesPerTask?: number
  /** Questions answered "allow" one after the other without a deny, a Stop or a message from the person. */
  allowsInARow?: number
  /** Allowed approvals for a spend-related action (purchase, subscription, transfer, card or payment entry) in one calendar day. */
  spendApprovalsPerDay?: number
  runMinutes?: number
}
export const LIMIT_NAMES = ['actionsPerMinute', 'actionsPerTask', 'sitesPerTask', 'allowsInARow', 'spendApprovalsPerDay', 'runMinutes'] as const satisfies readonly (keyof ManagedLimits)[]
export type LimitName = (typeof LIMIT_NAMES)[number]

export interface ManagedPattern { name: string; regex: string; flags?: string }

export interface ManagedPolicy {
  version: 1
  /** Unreadable / untrusted file: the agent is off (true) or the last good policy stays (false, the default). A deleted file: the agent is off until it is back or Acira restarts (true), or the policy ends (false). */
  strict: boolean
  note?: string
  issuedAt?: string
  /** `background: false`: Acira never stays running in the background after its last window closes (the person's Behaviour setting is forced off and shown locked). */
  agent: { allowed?: boolean; background?: boolean }
  /** `local` (a model on this computer), `kind:<provider kind>`, `id:<connection id>`, `model:<glob>`, or a bare provider kind. Present but empty = no AI connection at all. */
  connections: { allow?: string[] }
  /** LAND23: connectors (MCP servers). `directory` false = no public directory (no browse, no add from it); `allowList` = only these may be connected by ANY route; `localServers` false = no programs on this computer. Only ever stricter. */
  connectors: { directory?: boolean; allowList?: string[]; localServers?: boolean }
  /** The highest mode anyone may use (read_only < ask_first < skip_confirmations). */
  mode: { ceiling?: Posture }
  sites: { allow?: string[]; block?: string[] }
  /** Action classes forced to Block or Ask. There is deliberately no way to force Allow. */
  actions: { block?: ActionClass[]; ask?: ActionClass[] }
  vault: { agent?: boolean; mailCodes?: boolean; links?: boolean; cardLimitMinor?: number }
  /** `off`: never record. `always`: record every task, the person cannot turn it off. `on`: recording is on by default, the person may change it. */
  recording?: 'on' | 'off' | 'always'
  audit: { exportFolder?: string; maxFileMB?: number; keepFiles?: number }
  content: { stayLocalSites?: string[] }
  /**
   * R101 ENGINE5a (S8): network-position authentication (a company gateway, a VPN, a proxy) cannot be seen from the browser, so an organisation can DECLARE it. `treatEverySiteAsPrivate` (default off):
   * no page is ever labelled public (no "nothing stored" fact, no anonymous-session fact, no credential-less twin makes one public); the data-leaving rules then treat every read as private data, and
   * only a site the person named may receive text the model wrote. `internalDomains`: the same for these sites (a registrable domain and its sub-domains) when the first is off. Only ever stricter.
   */
  privacy: { treatEverySiteAsPrivate?: boolean; internalDomains?: string[] }
  limits: ManagedLimits
  masking: { categories: Partial<Record<MaskCategoryId, boolean>>; patterns: ManagedPattern[] }
  /**
   * R101 LEARN: learned answers (runtime/learned-answers.ts). `allowed` false = nothing is learned and no learned answer is used (the person's switch cannot turn it on);
   * `maxRecords` caps the records per profile (never above the built-in 200). Only ever stricter.
   */
  learning?: { allowed?: boolean; maxRecords?: number }
}

export type ManagedReason = 'none' | 'missing' | 'missing_strict' | 'unreadable' | 'malformed' | 'newer_version' | 'bad_signature' | 'missing_signature' | 'bad_key'
export interface ManagedSnapshot {
  state: 'none' | 'ok' | 'invalid' | 'untrusted'
  /** The policy in force: the file, or the last good one when the file is bad and the policy is not strict. null: none. */
  policy: ManagedPolicy | null
  /** Strict policy (or a signing key, or the strict marker) and the file cannot be used: the agent is off. */
  failClosed: boolean
  reason: ManagedReason
  /** One plain English sentence for the status (the panel words it through the catalog id `managed.status.<reason>`). */
  message: string | null
  file: string
  hash: string | null
  loadedAt: number
  /** Counts up on every reload that changed anything. */
  revision: number
  /** The location is writable by people who are not administrators (POSIX only: what Acira can see). */
  weakLocation: boolean
  signed: boolean
}

// ---- parsing -----------------------------------------------------------------------------------------------------------------

type Parsed = { ok: true; policy: ManagedPolicy; warnings: string[] } | { ok: false; reason: 'malformed' | 'newer_version'; error: string }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const SITE = /^[A-Za-z0-9*:/._\-[\]]{1,200}$/
const NAME = /^[A-Za-z0-9 _.\-]{1,60}$/
const KNOWN_TOP = new Set(['version', 'strict', 'note', 'issuedAt', 'agent', 'connections', 'mode', 'sites', 'actions', 'vault', 'recording', 'audit', 'content', 'limits', 'masking', 'connectors', 'privacy', 'learning'])
/** O3 (ruled 17 Dec 2026 by the team): the keys each section reads; any other key in a section is named in the same "Unknown setting ... ignored" warning as an unknown top-level key (a typo was a rule that silently did not exist) */
const KNOWN_IN: Readonly<Record<string, ReadonlySet<string>>> = {
  agent: new Set(['allowed', 'background']), connections: new Set(['allow']), connectors: new Set(['directory', 'allowList', 'localServers']), mode: new Set(['ceiling']), sites: new Set(['allow', 'block']),
  actions: new Set(['block', 'ask', 'allow']), vault: new Set(['agent', 'mailCodes', 'links', 'cardLimitMinor']), audit: new Set(['exportFolder', 'maxFileMB', 'keepFiles']), content: new Set(['stayLocalSites']),
  privacy: new Set(['treatEverySiteAsPrivate', 'internalDomains']), limits: new Set(LIMIT_NAMES), masking: new Set(['categories', 'patterns']), learning: new Set(['allowed', 'maxRecords']),
}

class Bad extends Error {}
const bad = (m: string): never => { throw new Bad(m) }

function strList(v: unknown, where: string, max = 200, test: RegExp = SITE): string[] {
  if (!Array.isArray(v)) return bad(`${where} must be a list`)
  if (v.length > max) return bad(`${where} has more than ${max} entries`)
  return v.map((x) => (typeof x === 'string' && test.test(x.trim()) ? x.trim() : bad(`${where} has an entry that is not valid`)))
}
function bool(v: unknown, where: string): boolean {
  return typeof v === 'boolean' ? v : bad(`${where} must be true or false`)
}
function posInt(v: unknown, where: string, max = 1_000_000_000): number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? v : bad(`${where} must be a whole number from 0 to ${max}`)
}
function section(root: Record<string, unknown>, key: string): Record<string, unknown> {
  const v = root[key]
  if (v === undefined) return {}
  return isObj(v) ? v : bad(`${key} must be an object`)
}
/**
 * REVIEW: the same shape the line below refuses, read through nested groups and with `{n,}` / `{n,m}` as repeats: a repeated group that holds a repeat anywhere inside it (`(\w{2,}\s?)+`, `((a+))+`) backtracks without end on
 * a long run of matching characters, and the masker runs it on every page text in the app's main process.
 */
function repeatsARepeat(regex: string): boolean {
  const open: boolean[] = [] // per open group: does it hold a repeat
  let held = false // the group that just closed held a repeat
  for (let i = 0; i < regex.length; i++) {
    const c = regex[i]!
    if (c === '\\') { i++; held = false; continue }
    if (c === '[') { const end = regex.indexOf(']', i + 2); i = end < 0 ? regex.length : end; held = false; continue } // a class: its characters are literal
    const q = c === '+' || c === '*' ? 1 : c === '{' ? (/^\{\d+(?:,\d*)?\}/.exec(regex.slice(i))?.[0].length ?? 0) : 0
    if (q > 0) {
      const bounded = c === '{' && /^\{(\d+)\}$/.test(regex.slice(i, i + q)) // `{3}`: exactly three, never a run
      if (held && !bounded) return true
      if (!bounded && open.length > 0) open[open.length - 1] = true
      i += q - 1; held = false; continue
    }
    if (c === '(') { open.push(false); held = false; continue }
    if (c === ')') { const inner = open.pop() ?? false; held = inner; if (inner && open.length > 0) open[open.length - 1] = true; continue }
    held = false
  }
  return false
}
/** A pattern an administrator gives for the masker: compiled once to prove it is valid; nested open-ended repeats (the shape of a runaway match) are refused. */
export function checkPattern(p: unknown, where: string): ManagedPattern {
  if (!isObj(p)) return bad(`${where} must be an object`)
  const name = typeof p.name === 'string' && NAME.test(p.name) ? p.name : bad(`${where}.name must be 1 to 60 plain characters`)
  const regex = typeof p.regex === 'string' && p.regex.length >= 1 && p.regex.length <= 200 ? p.regex : bad(`${where}.regex must be 1 to 200 characters`)
  const flags = p.flags === undefined ? undefined : typeof p.flags === 'string' && /^[imsu]{0,4}$/.test(p.flags) ? p.flags : bad(`${where}.flags may only use i, m, s, u`)
  if (/\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*{]/.test(regex) || repeatsARepeat(regex)) return bad(`${where}.regex repeats a repeat; write it without nesting`)
  try { new RegExp(regex, `g${flags ?? ''}`) } catch { return bad(`${where}.regex is not a valid pattern`) }
  return { name, regex, ...(flags ? { flags } : {}) }
}

export function parseManagedPolicy(text: string): Parsed {
  let raw: unknown
  try { raw = JSON.parse(text.replace(/^\uFEFF/, '')) } catch { return { ok: false, reason: 'malformed', error: 'The managed policy file is not valid JSON.' } }
  try {
    if (!isObj(raw)) return bad('The managed policy must be one JSON object.')
    if (typeof raw.version !== 'number' || !Number.isInteger(raw.version)) return bad('version must be a whole number')
    if (raw.version > MANAGED_SCHEMA_VERSION) return { ok: false, reason: 'newer_version', error: `The managed policy is version ${raw.version}; this Acira understands up to ${MANAGED_SCHEMA_VERSION}.` }
    if (raw.version < 1) return bad('version must be 1 or higher')
    const warnings = Object.keys(raw).filter((k) => !KNOWN_TOP.has(k)).map((k) => `Unknown setting "${k.slice(0, 40)}" ignored`)
    for (const [k, known] of Object.entries(KNOWN_IN)) { const sec = raw[k]; if (isObj(sec)) for (const key of Object.keys(sec)) if (!known.has(key)) warnings.push(`Unknown setting "${k}.${key.slice(0, 40)}" ignored`) } // O3
    { const cats = isObj(raw.masking) ? raw.masking.categories : undefined; if (isObj(cats)) for (const key of Object.keys(cats)) if (!(MASK_CATEGORIES as readonly string[]).includes(key)) warnings.push(`Unknown setting "masking.categories.${key.slice(0, 40)}" ignored`) }
    /** O4 (ruled 17 Dec 2026 by the team): a limit (and an audit size) is 1 or more; a 0 is read as 1 (as before) and named in a warning */
    const oneOrMore = (v: unknown, where: string, max = 1_000_000_000): number => {
      const n = typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? v : bad(`${where} must be a whole number, 1 or more (at most ${max})`)
      if (n === 0) warnings.push(`${where}: 0 is read as 1`)
      return Math.max(1, n)
    }
    const strict = raw.strict === undefined ? false : bool(raw.strict, 'strict')
    const agent = section(raw, 'agent')
    const connections = section(raw, 'connections')
    const connectors = section(raw, 'connectors')
    const mode = section(raw, 'mode')
    const sites = section(raw, 'sites')
    const actions = section(raw, 'actions')
    const vault = section(raw, 'vault')
    const audit = section(raw, 'audit')
    const content = section(raw, 'content')
    const privacy = section(raw, 'privacy')
    const limits = section(raw, 'limits')
    const masking = section(raw, 'masking')
    const out: ManagedPolicy = {
      version: 1, strict, agent: {}, connections: {}, connectors: {}, mode: {}, sites: {}, actions: {}, vault: {}, audit: {}, content: {}, privacy: {}, limits: {}, masking: { categories: {}, patterns: [] },
    }
    if (typeof raw.note === 'string') out.note = raw.note.slice(0, 300)
    if (typeof raw.issuedAt === 'string') out.issuedAt = raw.issuedAt.slice(0, 40)
    if (agent.allowed !== undefined) out.agent.allowed = bool(agent.allowed, 'agent.allowed')
    if (agent.background !== undefined) out.agent.background = bool(agent.background, 'agent.background')
    if (connections.allow !== undefined) out.connections.allow = strList(connections.allow, 'connections.allow', 100, /^[A-Za-z0-9*:._/\-@+]{1,120}$/)
    if (connectors.directory !== undefined) out.connectors.directory = bool(connectors.directory, 'connectors.directory')
    if (connectors.allowList !== undefined) out.connectors.allowList = strList(connectors.allowList, 'connectors.allowList', 200, /^[A-Za-z0-9*:._/\-@+]{1,160}$/) // REVIEW: `\-` (a plain `/-@` was a range: it refused every id with a hyphen, which made the whole file malformed, and let `<`, `=`, `>`, `;`, `?` through)
    if (connectors.localServers !== undefined) out.connectors.localServers = bool(connectors.localServers, 'connectors.localServers')
    if (mode.ceiling !== undefined) out.mode.ceiling = (POSTURES as readonly unknown[]).includes(mode.ceiling) ? (mode.ceiling as Posture) : bad('mode.ceiling must be read_only, ask_first or skip_confirmations')
    if (sites.allow !== undefined) out.sites.allow = strList(sites.allow, 'sites.allow')
    if (sites.block !== undefined) out.sites.block = strList(sites.block, 'sites.block')
    const classes = (v: unknown, where: string): ActionClass[] => strList(v, where, 80, /^[a-z_]{1,40}$/).map((c) => ((ACTION_CLASSES as readonly string[]).includes(c) ? (c as ActionClass) : bad(`${where} names an action class that does not exist: ${c.slice(0, 30)}`)))
    if (actions.block !== undefined) out.actions.block = classes(actions.block, 'actions.block')
    if (actions.ask !== undefined) out.actions.ask = classes(actions.ask, 'actions.ask')
    if (actions.allow !== undefined) return bad('actions.allow is not a setting: an organisation can force Ask or Block, never Allow')
    if (vault.agent !== undefined) out.vault.agent = bool(vault.agent, 'vault.agent')
    if (vault.mailCodes !== undefined) out.vault.mailCodes = bool(vault.mailCodes, 'vault.mailCodes')
    if (vault.links !== undefined) out.vault.links = bool(vault.links, 'vault.links')
    if (vault.cardLimitMinor !== undefined) out.vault.cardLimitMinor = posInt(vault.cardLimitMinor, 'vault.cardLimitMinor')
    if (raw.recording !== undefined) out.recording = raw.recording === 'on' || raw.recording === 'off' || raw.recording === 'always' ? raw.recording : bad('recording must be on, off or always')
    if (audit.exportFolder !== undefined) out.audit.exportFolder = typeof audit.exportFolder === 'string' && audit.exportFolder.length >= 1 && audit.exportFolder.length <= 400 && !audit.exportFolder.includes('\0') ? audit.exportFolder : bad('audit.exportFolder must be a folder path')
    if (audit.maxFileMB !== undefined) out.audit.maxFileMB = oneOrMore(audit.maxFileMB, 'audit.maxFileMB', 10_000)
    if (audit.keepFiles !== undefined) out.audit.keepFiles = oneOrMore(audit.keepFiles, 'audit.keepFiles', 100_000)
    if (content.stayLocalSites !== undefined) out.content.stayLocalSites = strList(content.stayLocalSites, 'content.stayLocalSites')
    if (privacy.treatEverySiteAsPrivate !== undefined) out.privacy.treatEverySiteAsPrivate = bool(privacy.treatEverySiteAsPrivate, 'privacy.treatEverySiteAsPrivate')
    if (privacy.internalDomains !== undefined) out.privacy.internalDomains = strList(privacy.internalDomains, 'privacy.internalDomains')
    for (const name of LIMIT_NAMES) if (limits[name] !== undefined) out.limits[name] = oneOrMore(limits[name], `limits.${name}`)
    const learning = section(raw, 'learning')
    if (learning.allowed !== undefined || learning.maxRecords !== undefined) {
      out.learning = {}
      if (learning.allowed !== undefined) out.learning.allowed = bool(learning.allowed, 'learning.allowed')
      if (learning.maxRecords !== undefined) out.learning.maxRecords = posInt(learning.maxRecords, 'learning.maxRecords', 200)
    }
    const cats = masking.categories === undefined ? {} : isObj(masking.categories) ? masking.categories : bad('masking.categories must be an object')
    for (const c of MASK_CATEGORIES) if (cats[c] !== undefined) out.masking.categories[c] = bool(cats[c], `masking.categories.${c}`)
    if (masking.patterns !== undefined) {
      if (!Array.isArray(masking.patterns) || masking.patterns.length > 30) return bad('masking.patterns must be a list of at most 30 patterns')
      out.masking.patterns = masking.patterns.map((p, i) => checkPattern(p, `masking.patterns[${i}]`))
    }
    return { ok: true, policy: out, warnings }
  } catch (e) {
    if (e instanceof Bad) return { ok: false, reason: 'malformed', error: e.message }
    throw e
  }
}

// ---- merging: the stricter of managed and user --------------------------------------------------------------------------------

export const clampPosture = (p: Posture, ceiling: Posture | undefined): Posture => (ceiling && POSTURE_RANK[p] > POSTURE_RANK[ceiling] ? ceiling : p)
/** A managed number is a ceiling: the person's own number may only be lower. `undefined` means "no limit at this level". */
export const stricterMax = (managed: number | undefined, user: number | undefined): number | undefined => (managed === undefined ? user : user === undefined ? managed : Math.min(managed, user))
const globToRegExp = (glob: string): RegExp => new RegExp(`^${glob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i')

export interface ConnectionFacts {
  /** The provider kind (openai, anthropic, ollama, acp:claude ...). */
  kind: string
  /** The connection's id in Settings. */
  id?: string
  /** A model on this computer. */
  local: boolean
  model?: string
}
export function connectionAllowed(allow: readonly string[] | undefined, c: ConnectionFacts): boolean {
  if (allow === undefined) return true
  const kind = c.kind.toLowerCase()
  for (const entry of allow) {
    const e = entry.toLowerCase()
    if (e === 'local' && c.local) return true
    if (e === kind || e === `kind:${kind}`) return true
    if (e.startsWith('kind:') && globToRegExp(e.slice(5)).test(kind)) return true
    if (e.startsWith('id:') && c.id && globToRegExp(e.slice(3)).test(c.id.toLowerCase())) return true
    if (e.startsWith('model:') && c.model && globToRegExp(e.slice(6)).test(c.model.toLowerCase())) return true
  }
  return false
}

/** Host of an origin or URL, lower case ('' when it has none). */
export function hostOfSite(site: string | undefined): string {
  if (!site) return ''
  try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(site) ? site : `https://${site}`).hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '') } catch { return '' } // REVIEW: `example.org.` (the fully qualified name) is the same site to the browser
}
/** A site pattern ("example.com" = the site and its subdomains, "*.example.com" = only subdomains, a full origin = that host) against a page address. */
export function siteMatches(pattern: string, site: string | undefined): boolean {
  const host = hostOfSite(site)
  if (!host) return false
  const p = pattern.trim().toLowerCase()
  if (p.startsWith('*.')) { const base = hostOfSite(p.slice(2)); return !!base && host.endsWith(`.${base}`) }
  const base = hostOfSite(p)
  return !!base && (host === base || host.endsWith(`.${base}`))
}

// ---- reading, trust, watching --------------------------------------------------------------------------------------------------

export interface ManagedLocations { file: string; sigFile: string; pubFile: string; strictMarker: string }

/** Where the machine-wide policy lives. `testDir` (a test profile's own folder) replaces the machine location and is only ever passed by code that checked it is a test profile. */
export function managedLocations(o: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; testDir?: string; registryFile?: string; programData?: string } = {}): ManagedLocations {
  const platform = o.platform ?? process.platform
  const dir = o.testDir ? o.testDir : o.registryFile ? path.dirname(o.registryFile) : platform === 'win32' ? path.win32.join(o.programData || 'C:\\ProgramData', 'Acira') : platform === 'darwin' ? '/Library/Application Support/Acira' : '/etc/acira'
  const file = o.registryFile && !o.testDir ? o.registryFile : path.join(dir, 'managed-policy.json')
  return { file, sigFile: `${file}.sig`, pubFile: path.join(path.dirname(file), 'managed-policy.pub'), strictMarker: path.join(path.dirname(file), 'managed-policy.strict') }
}

export function verifyDetached(data: Buffer, signatureB64: string, publicKeyPem: string): boolean {
  try {
    const key = createPublicKey(publicKeyPem)
    const sig = Buffer.from(signatureB64.trim(), 'base64')
    if (sig.length === 0) return false
    return cryptoVerify(key.asymmetricKeyType === 'ed25519' || key.asymmetricKeyType === 'ed448' ? null : 'sha256', data, key, sig)
  } catch { return false }
}

export interface ManagedPolicyOptions {
  locations: ManagedLocations
  watch?: boolean
  now?: () => number
  debounceMs?: number
  /** How long after a watch has started the file is read once more (default 1000 ms). */
  secondLookMs?: number
  /** The latest a change is read after the first event, however many follow (2000). */
  latestMs?: number
  log?: (message: string) => void
  /** Test seam: the file system (default: node:fs). */
  fsApi?: Pick<typeof fs, 'readFileSync' | 'statSync' | 'existsSync' | 'watch'>
  /** What outlives this service while Acira runs (managed-entry.ts keeps one per policy file): the agent's shutdown disposes the service that saw the policy, and the next one must not take its deleted file for "no policy". */
  memory?: ManagedMemory
  /** Where the platform says the machine folder is not protected (POSIX owner and mode by default). */
  weakLocation?: (file: string) => boolean
}

/** firm: the policy last seen was strict or had a key beside it. last: that policy, for the second in which a missing file may be one that is being saved. goneAt: when it was first missed (0 = given up). */
export interface ManagedMemory { firm?: boolean; last?: { policy: ManagedPolicy; hash: string; signed: boolean }; goneAt?: number }

export type ManagedSettingName =
  | 'agent.allowed' | 'agent.background' | 'mode.ceiling' | 'recording' | 'vault.agent' | 'vault.mailCodes' | 'vault.links' | 'vault.cardLimitMinor' | 'audit.exportFolder' | 'connectors.directory' | 'connectors.allowList' | 'connectors.localServers'
  | `masking.${MaskCategoryId}` | `limits.${LimitName}`

export interface ManagedPolicyService {
  snapshot(): ManagedSnapshot
  /** The value an organisation set for a setting, or undefined when it did not set it (the person's own choice applies). The hook other builders call. */
  managedSetting(name: ManagedSettingName): boolean | number | string | string[] | undefined
  /** The policy gives the agent no right to run, or the file cannot be trusted and the policy is strict. */
  agentAllowed(): boolean
  modeCeiling(): Posture | undefined
  clampPosture(p: Posture): Posture
  connectionAllowed(c: ConnectionFacts): boolean
  siteBlocked(site: string | undefined): boolean
  /** An allow-list exists and this site is not on it. */
  siteOffAllowList(site: string | undefined): boolean
  actionFloor(cc: ActionClass): 'block' | 'ask' | undefined
  stayLocalSites(): readonly string[]
  /** R101 ENGINE5a (S8): the organisation's declaration that network-position authentication exists: every site private, or these internal domains private (default: neither). */
  privacyScope(): { allPrivate: boolean; internalDomains: readonly string[] }
  limits(): ManagedLimits
  onChange(listener: (snapshot: ManagedSnapshot) => void): () => void
  /** Re-reads the file now (also what the watcher calls). */
  reload(): ManagedSnapshot
  /** The policy is kept somewhere else than this service was told (Windows: a question about where could not be answered at the start and a later answer names the company's own file). The SAME service
   *  moves: the locations and the memory of what was seen (by that file) are replaced, what it knew of the old file is forgotten, the watch is set up on the new folder, the file is read, and the listeners
   *  hear it when the snapshot differs. The same file again: nothing moves, nothing is heard. */
  moveTo(locations: ManagedLocations, memory?: ManagedMemory): ManagedSnapshot
  /** A task is about to start: the file as it is now, and the watch set up again if its folder was replaced (a deleted and re-made folder takes the watch with it, without a word). No policy folder on this computer: one look, nothing else. */
  refresh(): ManagedSnapshot
  dispose(): void
}

const NO_POLICY_FILE = (file: string, now: number): ManagedSnapshot => ({ state: 'none', policy: null, failClosed: false, reason: 'none', message: null, file, hash: null, loadedAt: now, revision: 0, weakLocation: false, signed: false })
const MESSAGES: Record<ManagedReason, string> = {
  none: '',
  missing: 'The policy file from your organisation is missing, so the agent is off until the file is back, or until Acira is restarted if the policy was removed on purpose.',
  missing_strict: 'The policy file from your organisation is missing, so the agent is off until the file is back.',
  unreadable: 'The policy file from your organisation could not be read, so the agent is off.',
  malformed: 'The policy file from your organisation is not valid, so the agent is off.',
  newer_version: 'The policy file from your organisation is from a newer version of Acira, so the agent is off.',
  bad_signature: 'The policy file from your organisation is not signed correctly, so the agent is off.',
  missing_signature: 'The policy file from your organisation has no signature, so the agent is off.',
  bad_key: 'The signing key from your organisation could not be read, so the agent is off.',
}
const MESSAGES_KEPT: Record<ManagedReason, string> = Object.fromEntries(Object.entries(MESSAGES).map(([k, v]) => [k, v.replace(', so the agent is off.', '. Acira keeps using the last good policy.')])) as Record<ManagedReason, string>
/** Not strict and no good policy since the start of Acira: there is nothing to keep, and the person is not told otherwise. */
const MESSAGES_NO_RULES: Record<ManagedReason, string> = Object.fromEntries(Object.entries(MESSAGES).map(([k, v]) => [k, v.replace('so the agent is off.', 'so none of its rules apply.')])) as Record<ManagedReason, string>

function posixWeak(file: string): boolean {
  if (process.platform === 'win32') return false
  try {
    const dir = fs.statSync(path.dirname(file))
    const f = fs.existsSync(file) ? fs.statSync(file) : undefined
    const owned = (s: fs.Stats): boolean => s.uid === 0 && (s.mode & 0o022) === 0
    return !owned(dir) || (!!f && !owned(f))
  } catch { return false }
}

export function createManagedPolicy(opts: ManagedPolicyOptions): ManagedPolicyService {
  const fsx = opts.fsApi ?? fs
  const now = opts.now ?? Date.now
  const log = (m: string): void => { try { opts.log?.(m) } catch { /* a logger must not matter */ } }
  let loc = opts.locations   // `let`: moveTo (a later answer about where the policy is kept) moves THIS service, it is never swapped for another one
  const listeners = new Set<(s: ManagedSnapshot) => void>()
  let good: { policy: ManagedPolicy; hash: string; signed: boolean } | null = null
  let warnedFor: string | null = null // O3: the policy file whose warnings were logged
  let snap: ManagedSnapshot = NO_POLICY_FILE(loc.file, now())
  let watchers: fs.FSWatcher[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  let secondLook: ReturnType<typeof setTimeout> | undefined
  let latest: ReturnType<typeof setTimeout> | undefined
  let gone: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  let memory: ManagedMemory = opts.memory ?? {}
  /** The policy folder the watch was set up on (its identity on the disk), 'none' while there is none. */
  let watched: string | undefined
  /** The watch could not be set up, or has reported an error: the next task's start tries again. */
  let broken = false

  /** N-2: on a disk that keeps no birth time the value can follow the change time, so the same device and inode with another birth time, within a few seconds of the last arm, is not "another folder". A deleted and recreated folder that got the same inode still differs after those seconds, and with another inode at once. */
  let armedAt = -Infinity
  let recheck: ReturnType<typeof setTimeout> | undefined
  const folderChanged = (at: string): boolean => {
    if (at === watched) return false
    const id = (v: string): string => v.split(':').slice(0, 2).join(':')
    const notYet = at !== 'none' && watched !== undefined && watched !== 'none' && id(at) === id(watched) && now() - armedAt < 5000
    // "not yet" is only true for a few seconds: one more look when they are over (a folder deleted and made again with the same inode, just after an arm, has a watch that hears nothing more)
    if (notYet && !recheck && !disposed) { recheck = setTimeout(() => { recheck = undefined; if (!disposed) look() }, Math.max(1, armedAt + 5000 - now() + 50)); recheck.unref?.() }
    return !notYet
  }
  const folder = (): string => { try { const s = fsx.statSync(path.dirname(loc.file)); return `${s.dev}:${s.ino}:${s.birthtimeMs}` } catch { return 'none' } }

  const read = (p: string): Buffer | 'none' | 'error' => {
    try { return fsx.readFileSync(p) } catch (e) { return (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'none' : 'error' }
  }
  const sameSnap = (a: ManagedSnapshot, b: ManagedSnapshot): boolean => a.state === b.state && a.hash === b.hash && a.reason === b.reason && a.failClosed === b.failClosed && a.weakLocation === b.weakLocation

  function evaluate(): ManagedSnapshot {
    const t = now()
    const body = read(loc.file)
    const markerStrict = read(loc.strictMarker) !== 'none'
    const pubRaw = read(loc.pubFile)
    const keyConfigured = pubRaw !== 'none'
    const weak = (opts.weakLocation ?? posixWeak)(loc.file)
    const base = { file: loc.file, loadedAt: t, weakLocation: weak }
    const fail = (reason: ManagedReason, strictFlag: boolean, state: 'invalid' | 'untrusted'): ManagedSnapshot => {
      const failClosed = strictFlag || markerStrict || keyConfigured || good?.policy.strict === true
      log(`managed policy: ${reason}${failClosed ? ' (failing closed)' : good ? ' (last good policy kept)' : ' (no policy applies)'}`)
      return { ...base, state, policy: failClosed ? null : good?.policy ?? null, failClosed, reason, message: failClosed ? MESSAGES[reason] : good ? MESSAGES_KEPT[reason] : MESSAGES_NO_RULES[reason], hash: good?.hash ?? null, revision: snap.revision, signed: good?.signed ?? false }
    }
    if (body === 'none') {
      // no file: a plain policy that was there and was removed stops applying (an administrator removing it means it); a strict marker without a file is a deployment that lost its policy; a strict or a signed policy that
      // this Acira has seen is not dropped by deleting it. A key alone, with no policy seen since the start, asks for nothing.
      if (markerStrict) return fail('missing_strict', true, 'invalid')
      if (memory.firm) {
        memory.goneAt ??= t
        if (!good && memory.last && t - memory.goneAt < (opts.secondLookMs ?? 1000)) { // a new service in the moment of a save: the policy still applies, and the second look decides
          good = memory.last
          return { ...base, state: 'ok', policy: good.policy, failClosed: false, reason: 'none', message: null, hash: good.hash, revision: snap.revision, signed: good.signed }
        }
        memory.goneAt = 0
        return fail('missing', true, 'invalid')
      }
      good = null
      return { ...NO_POLICY_FILE(loc.file, t), weakLocation: weak, revision: snap.revision }
    }
    memory.goneAt = undefined
    if (keyConfigured) memory.firm = true
    if (body === 'error') return fail('unreadable', false, 'invalid')
    let signed = false
    if (keyConfigured) {
      if (pubRaw === 'error') return fail('bad_key', true, 'untrusted')
      const sigRaw = read(loc.sigFile)
      if (sigRaw === 'none' || sigRaw === 'error') return fail('missing_signature', true, 'untrusted')
      if (!verifyDetached(body, sigRaw.toString('utf8'), (pubRaw as Buffer).toString('utf8'))) return fail('bad_signature', true, 'untrusted')
      signed = true
    }
    const text = body.toString('utf8')
    const parsed = parseManagedPolicy(text)
    const strictHint = /"strict"\s*:\s*true/.test(text)
    if (!parsed.ok && strictHint) memory.firm = true
    if (!parsed.ok) return fail(parsed.reason, strictHint, 'invalid')
    const hash = createHash('sha256').update(body).digest('hex')
    if (parsed.warnings.length > 0 && warnedFor !== hash) { warnedFor = hash; for (const w of parsed.warnings.slice(0, 20)) log(`managed policy: ${w}`) } // O3: what the policy ignores reaches the log, once per policy file
    good = memory.last = { policy: parsed.policy, hash, signed }
    memory.firm = parsed.policy.strict || keyConfigured
    return { ...base, state: 'ok', policy: parsed.policy, failClosed: false, reason: 'none', message: null, hash, revision: snap.revision, signed }
  }

  function reload(): ManagedSnapshot {
    const next = evaluate()
    const changed = !sameSnap(snap, next)
    snap = changed ? { ...next, revision: snap.revision + 1 } : { ...snap, loadedAt: next.loadedAt }
    if (changed) for (const l of [...listeners]) try { l(snap) } catch { /* a listener never blocks a reload */ }
    return snap
  }
  /** What the watch heard, or the second look. A file that is not there may be one that is just being saved (deleted, then written), so a policy that applies is given up only when the file is still gone a second later. */
  const look = (): void => {
    if (timer) clearTimeout(timer)
    if (latest) clearTimeout(latest)
    timer = latest = undefined
    if (disposed) return
    if (opts.watch !== false && folderChanged(folder())) arm() // the folder is another one, or gone: its watch hears nothing more, and a file that is put back must be heard
    if (good && read(loc.file) === 'none' && read(loc.strictMarker) === 'none') {
      if (!gone) { gone = setTimeout(() => { gone = undefined; if (!disposed) reload() }, opts.secondLookMs ?? 1000); gone.unref?.() }
      return
    }
    if (gone) { clearTimeout(gone); gone = undefined }
    reload()
  }
  // a little after the last change, so half a file is not read; but never later than 2 s after the first one, however often the folder is touched
  const schedule = (): void => {
    if (disposed) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(look, opts.debounceMs ?? 250)
    timer.unref?.()
    if (!latest) { latest = setTimeout(look, opts.latestMs ?? 2000); latest.unref?.() }
  }
  function arm(): void {
    if (opts.watch === false || disposed) return
    for (const w of watchers) try { w.close() } catch { /* closed */ }
    watchers = []
    watched = folder()
    armedAt = now()
    const dir = path.dirname(loc.file)
    const names = new Set([path.basename(loc.file), path.basename(loc.sigFile), path.basename(loc.pubFile), path.basename(loc.strictMarker), path.basename(dir)]) // the folder's own name: it was moved away
    broken = false
    try {
      if (fsx.existsSync(dir)) {
        watchers.push(fsx.watch(dir, { persistent: false }, (_ev, name) => { if (!name || names.has(String(name))) schedule() }))
      } else {
        // the folder is not there yet: wait for it to appear in its parent, then watch it
        const parent = path.dirname(dir)
        if (fsx.existsSync(parent)) watchers.push(fsx.watch(parent, { persistent: false }, (_ev, name) => { if (!name || String(name) === path.basename(dir)) { arm(); schedule() } }))
      }
      for (const w of watchers) w.on('error', () => { broken = true; schedule() }) // a lost watch: the look sets it up again if the folder is another one, else the next task's start does
    } catch (e) { broken = true; log(`managed policy: not watched (${e instanceof Error ? e.name : 'error'})`) }
    // A watch does not hear at once (on a Mac it starts a moment after it was asked for), and a change in that moment would only have been read at the next change or the next start. For an organisation's rule that is
    // too weak, so the file is read once more when the watch surely hears. Its own timer: an event that puts the ordinary reload off never puts this one off.
    if (secondLook) clearTimeout(secondLook)
    secondLook = setTimeout(() => { secondLook = undefined; look() }, opts.secondLookMs ?? 1000)
    secondLook.unref?.()
  }

  arm() // first the watch, then the read: a change between the two is heard or read, never neither
  snap = evaluate()
  snap = { ...snap, revision: snap.state === 'none' ? 0 : 1 }

  const p = (): ManagedPolicy | null => snap.policy
  const svc: ManagedPolicyService = {
    snapshot: () => snap,
    agentAllowed: () => !snap.failClosed && p()?.agent.allowed !== false,
    modeCeiling: () => p()?.mode.ceiling,
    clampPosture: (x) => clampPosture(x, p()?.mode.ceiling),
    connectionAllowed: (c) => connectionAllowed(p()?.connections.allow, c),
    siteBlocked: (site) => (p()?.sites.block ?? []).some((b) => siteMatches(b, site)),
    siteOffAllowList: (site) => { const a = p()?.sites.allow; return a !== undefined && !!hostOfSite(site) && !a.some((x) => siteMatches(x, site)) },
    actionFloor: (cc) => (p()?.actions.block?.includes(cc) ? 'block' : p()?.actions.ask?.includes(cc) ? 'ask' : undefined),
    stayLocalSites: () => p()?.content.stayLocalSites ?? [],
    privacyScope: () => ({ allPrivate: p()?.privacy.treatEverySiteAsPrivate === true, internalDomains: p()?.privacy.internalDomains ?? [] }),
    limits: () => p()?.limits ?? {},
    managedSetting(name) {
      const pol = p()
      if (!pol) return undefined
      if (name === 'agent.allowed') return pol.agent.allowed
      if (name === 'agent.background') return pol.agent.background
      if (name === 'mode.ceiling') return pol.mode.ceiling
      if (name === 'recording') return pol.recording
      if (name === 'vault.agent') return pol.vault.agent
      if (name === 'vault.mailCodes') return pol.vault.mailCodes
      if (name === 'vault.links') return pol.vault.links
      if (name === 'vault.cardLimitMinor') return pol.vault.cardLimitMinor
      if (name === 'audit.exportFolder') return pol.audit.exportFolder
      if (name === 'connectors.directory') return pol.connectors.directory
      if (name === 'connectors.allowList') return pol.connectors.allowList
      if (name === 'connectors.localServers') return pol.connectors.localServers
      if (name.startsWith('masking.')) return pol.masking.categories[name.slice(8) as MaskCategoryId]
      if (name.startsWith('limits.')) return pol.limits[name.slice(7) as LimitName]
      return undefined
    },
    onChange(l) { listeners.add(l); return () => listeners.delete(l) },
    reload,
    moveTo(locations, nextMemory) {
      if (disposed || locations.file === loc.file) return snap
      for (const t of [recheck, timer, secondLook, latest, gone]) if (t) clearTimeout(t)
      recheck = timer = secondLook = latest = gone = undefined
      for (const w of watchers) try { w.close() } catch { /* closed */ }
      watchers = []
      loc = locations
      memory = nextMemory ?? {}
      good = null
      warnedFor = null
      watched = undefined
      broken = false
      armedAt = -Infinity
      arm()
      const next = evaluate()
      const changed = !sameSnap(snap, next)
      snap = changed ? { ...next, revision: snap.revision + 1 } : { ...snap, file: next.file, loadedAt: next.loadedAt }
      if (changed) for (const l of [...listeners]) try { l(snap) } catch { /* a listener never blocks a move */ }
      return snap
    },
    refresh() {
      if (disposed) return snap
      const at = folder()
      if (at === 'none' && snap.state === 'none') return snap
      if (opts.watch !== false && (broken || folderChanged(at))) arm()
      look()
      return snap
    },
    dispose() {
      disposed = true
      if (recheck) clearTimeout(recheck)
      if (timer) clearTimeout(timer)
      for (const t of [secondLook, latest, gone]) if (t) clearTimeout(t)
      for (const w of watchers) try { w.close() } catch { /* closed */ }
      watchers = []
      listeners.clear()
    },
  }
  return svc
}

/** A service with no file: nothing is managed. The default when no location is given (unit tests, a build without the feature). */
export function noManagedPolicy(): ManagedPolicyService {
  return createManagedPolicy({ locations: { file: path.join('/nonexistent-acira', 'managed-policy.json'), sigFile: '', pubFile: path.join('/nonexistent-acira', 'managed-policy.pub'), strictMarker: path.join('/nonexistent-acira', 'managed-policy.strict') }, watch: false, weakLocation: () => false })
}
