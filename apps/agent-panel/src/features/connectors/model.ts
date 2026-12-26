import { tr, listFacts } from '../../ui/tr'
// SPDX-License-Identifier: AGPL-3.0-only
// Stream G: Connectors (Acira as an MCP client). Shapes of `connectors.*` answers (packages/agent-core/src/mcp/client.ts
// `ConnectorView`) and the small parsers behind the add form. Header and env VALUES are typed once into the form and
// handed to main; they never come back.

export type ConnectorState = 'needs_confirmation' | 'disabled' | 'idle' | 'connecting' | 'ready' | 'error' | 'needs_signin'

export type AuthState = 'signed_out' | 'authorizing' | 'signed_in' | 'needs_reauth'

export interface ConnectorTool {
  name: string
  toolName: string
  description: string
  readOnlyHint: boolean
  /** Runs without asking right now (read-only claim, reads trusted, not pinned to ask). Absent in older answers. */
  allowed?: boolean
  /** New or different since the person trusted the connector. */
  changed?: boolean
  /** Switched on: the assistant may use it. False = the person turned this tool off. Absent in older answers = on. */
  enabled?: boolean
  /** What the tool does (R101 connectors): grouping and the badge. Absent in older answers. */
  kind?: 'read' | 'write' | 'send' | 'delete' | 'pay'
  /** The tool in words ("Send message"). */
  label?: string
}

/** What differs from the tools the person trusted (a changed tool, a new one, a removed one). */
export interface DriftEntry {
  tool: string
  change: 'added' | 'removed' | 'changed'
  parts?: Array<'description' | 'parameters' | 'read_only_claim' | 'destructive_claim'>
  wasReadOnly?: boolean
  nowReadOnly?: boolean
}

export interface ConnectorView {
  id: string
  name: string
  transport: 'http' | 'stdio'
  url?: string
  command?: string
  args?: string[]
  trustReads: boolean
  enabled: boolean
  createdAt: number
  state: ConnectorState
  commandLine: string
  envNames: string[]
  headerNames: string[]
  confirmed: boolean
  tools: ConnectorTool[]
  error?: string
  secretsInMemoryOnly: boolean
  auth?: 'oauth'
  authState?: AuthState
  catalogId?: string
  askTools?: string[]
  drift?: DriftEntry[]
  /** Tools switched off (names as the server lists them). */
  disabledTools?: string[]
  /** About how many tokens of tool descriptions this connector adds to every step if all its tools are offered. */
  schemaTokens?: number
  /** The connected tools together are over budget, so the assistant searches them and loads the few a task needs instead of getting all of them each step. */
  lazyTools?: boolean
  /** Tools (names as the server lists them) left out because another connector already has a tool with the same name. */
  nameClashes?: string[]
  /** "Only read" is on: every tool that changes something is left out. */
  readOnlyMode?: boolean
  /** Who is connected, when the vendor said ("Connected as ..."). */
  accountLabel?: string
  /** Where it came from when not the ready-made list: the public directory or an address the person pasted. Neither means Acira checked it. */
  origin?: { source: 'registry' | 'pasted'; key: string; tier: 'verified' | 'community'; publisher: string; host: string }
}

export const STATE_TEXT: Record<ConnectorState, string> = {
  needs_confirmation: tr("pn.connectors.model.waitingForYourOkTo"),
  disabled: tr("setup.off"),
  idle: tr("pn.connectors.model.onStartsWhenFirstUsed"),
  connecting: tr("aciraSettings.starting"),
  ready: tr("al.running"),
  error: tr("pn.connectors.model.couldNotStart"),
  needs_signin: tr("pn.connectors.model.signInToConnect"),
}

export type CatalogAuth = 'oauth' | 'oauth_client' | 'token' | 'personal_url'

/** One entry of the one-click catalog (data only; the addresses live in packages/agent-core/src/mcp/connector-catalog.ts). */
export interface CatalogItem {
  id: string
  name: string
  letter: string
  description: string
  category: 'app' | 'broker'
  url?: string
  urlHint?: string
  auth: CatalogAuth
  urlStatus: 'verified' | 'unverified'
  docsUrl: string
  trustReadsDefault: boolean
  note?: string
  /** Connector id when already added. */
  addedAs?: string
  /** What it can do, in plain words. */
  can?: { reads: string[]; changes: string[] }
  /** R101 CONN-SPLIT: false when the vendor needs an app registered with it that this build does not have ("Not available yet", no Connect; the person's own app still connects from the details). */
  registered?: boolean
}

/** Can Connect be offered as it is? A row that signs in on its own always can; a row that needs an app registered with the vendor only when this build has one. */
export const isReady = (c: Pick<CatalogItem, 'auth' | 'registered'>): boolean => c.auth !== 'oauth_client' || c.registered === true

export const AUTH_TEXT: Record<CatalogAuth, string> = {
  oauth: tr("websiteauthdialog.signIn"),
  oauth_client: tr("pn.connectors.model.needsASignInApp"),
  token: tr("pn.connectors.model.accessToken"),
  personal_url: tr("pn.connectors.model.yourPersonalAddress"),
}

export function normalizeCatalog(raw: unknown): CatalogItem[] {
  const list = raw && typeof raw === 'object' ? (raw as { catalog?: unknown }).catalog : undefined
  return Array.isArray(list) ? (list as CatalogItem[]) : []
}

/** One line per difference, in plain words (what the person is asked to accept). */
export function describeDrift(d: DriftEntry): string {
  if (d.change === 'added') return tr("pn.connectors.model.newTool", { tool: d.tool })
  if (d.change === 'removed') return tr("pn.connectors.model.toolIsGone", { tool: d.tool })
  const what = listFacts((d.parts ?? []).map((p) => (p === 'description' ? 'its description' : p === 'parameters' ? 'what it accepts' : p === 'read_only_claim' ? (d.nowReadOnly ? 'it now says it only reads' : 'it no longer says it only reads') : tr("pn.connectors.model.itsDestructiveLabel"))))
  return `"${d.tool}" changed: ${what || 'something'}`
}

/** The host of an address for display (never a path or query: a personal address can carry a secret). */
export function hostOf(url: string | undefined): string {
  if (!url) return ''
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

export function normalizeConnectors(raw: unknown): ConnectorView[] {
  const list = raw && typeof raw === 'object' ? (raw as { connectors?: unknown }).connectors : undefined
  return Array.isArray(list) ? (list as ConnectorView[]) : []
}

/** Splits a command-line style string into arguments; double quotes group words ("C:\Program Files\x" stays one). */
export function parseArgs(input: string): string[] {
  const out: string[] = []
  let cur = ''
  let quoted = false
  let any = false
  for (const ch of input.trim()) {
    if (ch === '"') {
      quoted = !quoted
      any = true
    } else if (/\s/.test(ch) && !quoted) {
      if (any || cur) out.push(cur)
      cur = ''
      any = false
    } else {
      cur += ch
      any = true
    }
  }
  if (any || cur) out.push(cur)
  return out
}

/** "KEY=value" per line. Names only [A-Za-z_][A-Za-z0-9_]*. */
export function parseEnv(input: string): { env: Record<string, string>; bad?: string } {
  const env: Record<string, string> = {}
  for (const raw of input.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const i = line.indexOf('=')
    const k = i < 0 ? '' : line.slice(0, i).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) return { env: {}, bad: line.slice(0, 30) }
    env[k] = line.slice(i + 1)
  }
  return { env }
}

/** "Name: value" per line. */
export function parseHeaders(input: string): { headers: Record<string, string>; bad?: string } {
  const headers: Record<string, string> = {}
  for (const raw of input.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const i = line.indexOf(':')
    const k = i < 0 ? '' : line.slice(0, i).trim()
    if (!/^[A-Za-z0-9-]+$/.test(k)) return { headers: {}, bad: line.slice(0, 30) }
    headers[k] = line.slice(i + 1).trim()
  }
  return { headers }
}
