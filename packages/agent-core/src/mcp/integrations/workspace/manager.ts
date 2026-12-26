// SPDX-License-Identifier: AGPL-3.0-only
// Google and Microsoft 365 accounts as NATIVE connectors: the person signs in once (OAuth + PKCE in an Acira tab, loopback redirect), picks which
// services to connect, and the agent gets tools like `google__gmail_search` or `microsoft__outlook_send_mail`.
//
// How they stay inside the security model (same as every MCP connector, mcp/client.ts):
//   - every tool is an AciraTool, so EVERY call passes the dispatcher: facts say `kind:'connector'`, origin `mcp:<provider>`, with the call's canonical
//     arguments (recipients, subject, ids ...) in the facts and so in the approval digest, the card, the taint and recipient checks;
//   - writes (create draft/event, send mail, append rows) are connector_write = Ask; a read asks until the person trusts "reads from this account"
//     (the visible Allow rule `connector_read` on `mcp:<provider>`), which can be turned off at any time;
//   - results (mail bodies, documents, event notes) are third-party text: they go back as `data.text` with `origin: mcp:<provider>`, which the
//     dispatcher wraps in its untrusted envelope and taint-tags;
//   - tokens live in a SecretBox cipher (memory only without secure storage), are refreshed single-flight, revoked at the vendor on Disconnect, and
//     never reach the model, a log, a replay or the panel. A dead sign-in answers "sign in again" and opens nothing by itself.
// Arguments are validated (zod, strict) before any request; header values cannot carry line breaks; spreadsheet cells are written as plain text.

import { z } from 'zod'
import { RenewalRefused, createRotatingPair, type RotatingPair } from '../../../auth/rotating-pair'
import type { AciraTool, ActionFacts, SecretBox, Store, ToolResult } from '../../../contracts'
import { connectorToolName } from '../../client'
import type { ConnectorTrustRules } from '../../connector-rules'
import { canonicalArgs, declaredKeys, refusalToSend, toolSchemaHash } from '../../connector-pins'
import { systemClock, type Clock, type Logger } from '../../ports'
import type { IntegrationsConfig } from '../config'
import { SecretStore } from '../secrets'
import { IntegrationError, httpJson, obj, str, safeMessage, type FetchFn } from '../util'
import { createApiClient, type ApiClient } from './api'
import { GOOGLE_API_HOSTS, GOOGLE_SERVICES, GOOGLE_OPS, GOOGLE_USERINFO_URL, googleSpec, type ServiceDef } from './google'
import { GRAPH, MICROSOFT_API_HOSTS, MICROSOFT_OPS, MICROSOFT_SERVICES, microsoftSpec } from './microsoft'
import { authorize, refresh, revoke, type OAuthSpec, type Tokens } from './oauth-code'
import type { Attachment, OpEnv, WorkspaceOp, WorkspaceProvider } from './ops'

export interface AccountRow {
  id: string
  kind: 'account'
  provider: WorkspaceProvider
  services: string[]
  email?: string
  /** SecretBox cipher of {tokens, client?}. Memory only when there is no secure storage. */
  secret?: string
  scopes: string[]
  trustReads: boolean
  trustRuleId?: string
  status: 'signed_in' | 'needs_reauth'
  createdAt: number
  updatedAt: number
}

interface AccountSecret {
  tokens: Tokens
  /** The person's own OAuth client (wins over the app's). */
  client?: { clientId: string; clientSecret?: string }
}

export interface AccountView {
  provider: WorkspaceProvider
  name: string
  /** The app has an OAuth client for it (founder's or the person's own). */
  configured: boolean
  clientSource: 'app' | 'person' | 'none'
  services: Array<{ id: string; name: string; note?: string; enabled: boolean }>
  connected: boolean
  state: 'idle' | 'authorizing' | 'signed_in' | 'needs_reauth'
  email?: string
  trustReads: boolean
  error?: string
  tools: Array<{ name: string; title: string; effect: 'read' | 'write'; notifies: boolean }>
  secretsInMemoryOnly: boolean
  /** What the person must register when they use their own OAuth client. */
  ownClientHelp: { redirect: string; where: string }
}

export interface WorkspaceManagerDeps {
  store: Store
  secrets?: SecretBox
  config: IntegrationsConfig
  registry?: { registerTool(tool: AciraTool, opts?: { replace?: boolean }): void; unregisterTool(name: string): void }
  trustRules?: ConnectorTrustRules
  openUrl?: (url: string) => void | Promise<void>
  /** A tool call found the sign-in dead: tell the person in the chat of that run. */
  onAuthNeeded?: (n: { provider: WorkspaceProvider; name: string; runId?: string }) => void
  fetch?: FetchFn
  clock?: Clock
  log?: Logger
  /** The evidence page of the finished task a SHARE run is reporting (only for that run's id; undefined for any other run). */
  evidenceFor?: (runId: string) => Promise<Attachment | undefined>
  /** Test seams. */
  oauthUrls?: Partial<Record<WorkspaceProvider, Partial<Pick<OAuthSpec, 'authUrl' | 'tokenUrl' | 'revokeUrl'>>>>
  callbackPorts?: number[]
  callbackTimeoutMs?: number
}

const NAMES: Record<WorkspaceProvider, string> = { google: 'Google', microsoft: 'Microsoft 365' }
const SERVICES: Record<WorkspaceProvider, readonly ServiceDef[]> = { google: GOOGLE_SERVICES, microsoft: MICROSOFT_SERVICES }
const OPS: Record<WorkspaceProvider, readonly WorkspaceOp[]> = { google: GOOGLE_OPS, microsoft: MICROSOFT_OPS }
const HOSTS: Record<WorkspaceProvider, string[]> = { google: GOOGLE_API_HOSTS, microsoft: MICROSOFT_API_HOSTS }
const rowId = (p: WorkspaceProvider): string => `account:${p}`
export const MAX_RESULT_CHARS = 100_000

interface Flow {
  cancel(): void
  done: Promise<void>
  error?: string
}

export class WorkspaceManager {
  private readonly secrets: SecretStore
  private readonly clock: Clock
  private readonly flows = new Map<WorkspaceProvider, Flow>()
  private readonly pairs = new Map<WorkspaceProvider, RotatingPair<Tokens>>()
  private readonly lastError = new Map<WorkspaceProvider, string>()
  private registered = new Set<string>()

  constructor(private readonly deps: WorkspaceManagerDeps) {
    this.secrets = new SecretStore(deps.secrets)
    this.clock = deps.clock ?? systemClock
  }

  private repo() {
    return this.deps.store.repo<AccountRow>('integrations')
  }

  private row(p: WorkspaceProvider): AccountRow | undefined {
    const r = this.repo().get(rowId(p))
    return r && r.kind === 'account' ? r : undefined
  }

  private secretOf(row: AccountRow): AccountSecret | undefined {
    return this.secrets.open<AccountSecret>(row.id, row.secret)
  }

  /** Writes the row (and its secret). The one place a cipher is produced. */
  private put(row: AccountRow, secret?: AccountSecret): AccountRow {
    const next: AccountRow = { ...row, updatedAt: this.clock.now() }
    if (secret) {
      const cipher = this.secrets.seal(next.id, secret)
      if (cipher) next.secret = cipher
      else delete next.secret
    }
    this.repo().put(next)
    return next
  }

  // ---- OAuth client + spec -----------------------------------------------------------------------------------------

  private client(p: WorkspaceProvider, own?: { clientId: string; clientSecret?: string }): { clientId: string; clientSecret?: string; source: 'app' | 'person' } | undefined {
    if (own?.clientId) return { ...own, source: 'person' }
    const c = this.deps.config
    if (p === 'google' && c.google.configured) return { clientId: c.google.clientId, ...(c.google.clientSecret ? { clientSecret: c.google.clientSecret } : {}), source: 'app' }
    if (p === 'microsoft' && c.microsoft.configured) return { clientId: c.microsoft.clientId, source: 'app' }
    return undefined
  }

  private spec(p: WorkspaceProvider, services: string[], client: { clientId: string; clientSecret?: string }): OAuthSpec {
    const urls = this.deps.oauthUrls?.[p]
    return p === 'google'
      ? googleSpec({ clientId: client.clientId, ...(client.clientSecret ? { clientSecret: client.clientSecret } : {}), services, ...(urls ? { urls } : {}) })
      : microsoftSpec({ clientId: client.clientId, tenant: this.deps.config.microsoft.tenant, services, ...(urls ? { urls } : {}) })
  }

  // ---- view -----------------------------------------------------------------------------------------------------------

  list(): AccountView[] {
    return (['google', 'microsoft'] as WorkspaceProvider[]).map((p) => this.view(p))
  }

  view(p: WorkspaceProvider): AccountView {
    const row = this.row(p)
    const secret = row ? this.secretOf(row) : undefined
    const c = this.client(p, secret?.client)
    const flow = this.flows.get(p)
    const enabled = new Set(row?.services ?? [])
    const state: AccountView['state'] = flow && !flow.error ? 'authorizing' : row ? (row.status === 'signed_in' ? 'signed_in' : 'needs_reauth') : 'idle'
    const err = this.lastError.get(p) ?? flow?.error
    return {
      provider: p,
      name: NAMES[p],
      configured: !!c,
      clientSource: c ? c.source : 'none',
      services: SERVICES[p].map((s) => ({ id: s.id, name: s.name, ...(s.note ? { note: s.note } : {}), enabled: enabled.has(s.id) })),
      connected: !!row && row.status === 'signed_in',
      state,
      ...(row?.email ? { email: row.email } : {}),
      trustReads: row?.trustReads === true,
      ...(err ? { error: err } : {}),
      tools: row ? this.opsFor(row).map((o) => ({ name: connectorToolName(p, o.name), title: o.title, effect: o.effect, notifies: o.notifies === true })) : [],
      secretsInMemoryOnly: !this.secrets.onDisk && !!row,
      ownClientHelp:
        p === 'google'
          ? { redirect: 'http://127.0.0.1 (any port)', where: 'Google Cloud console > APIs & Services > Credentials > OAuth client ID > Application type "Desktop app"' }
          : { redirect: 'http://localhost/oauth/callback', where: 'Microsoft Entra > App registrations > Authentication > "Mobile and desktop applications", allow public client flows' },
    }
  }

  private opsFor(row: AccountRow): WorkspaceOp[] {
    return OPS[row.provider].filter((o) => row.services.includes(o.service))
  }

  // ---- connect / cancel / disconnect -----------------------------------------------------------------------------------

  /**
   * Opens the sign-in page and returns at once; the rest completes in the background (the panel polls `view`). `services` replaces the set the
   * person wants connected (adding one later asks again with the union of scopes). `ownClient` (the person's own OAuth client) is kept encrypted.
   */
  async connect(p: WorkspaceProvider, input: { services: string[]; ownClient?: { clientId: string; clientSecret?: string } }): Promise<AccountView> {
    if (this.flows.has(p) && !this.flows.get(p)!.error) throw new IntegrationError('busy', 'A sign-in is already open. Finish it, or cancel it first.')
    const known = new Set(SERVICES[p].map((s) => s.id))
    const services = [...new Set(input.services.filter((s) => known.has(s)))]
    if (services.length === 0) throw new IntegrationError('invalid', 'Pick at least one service.')
    const prev = this.row(p)
    const prevSecret = prev ? this.secretOf(prev) : undefined
    const own = input.ownClient?.clientId?.trim()
      ? { clientId: input.ownClient.clientId.trim().slice(0, 300), ...(input.ownClient.clientSecret?.trim() ? { clientSecret: input.ownClient.clientSecret.trim().slice(0, 500) } : {}) }
      : prevSecret?.client
    const client = this.client(p, own)
    if (!client) throw new IntegrationError('not_configured', `${NAMES[p]} sign-in is not set up in this build. Add your own OAuth client in the advanced options.`)
    if (!this.deps.openUrl) throw new IntegrationError('unavailable', 'Sign-in is not available here.')
    const wanted = [...new Set([...(prev?.services ?? []), ...services])]
    const spec = this.spec(p, wanted, client)
    const controller = new AbortController()
    this.lastError.delete(p)
    // Resolve once the page is open: authorize() opens it before waiting; the promise `opened` tells us.
    let opened!: () => void
    const openedP = new Promise<void>((r) => (opened = r))
    const flow: Flow = {
      cancel: () => controller.abort(),
      done: (async () => {
        try {
          const { tokens, scopes } = await authorize(spec, {
            openUrl: async (url) => {
              await this.deps.openUrl!(url)
              opened()
            },
            ...(this.deps.fetch ? { fetch: this.deps.fetch } : {}),
            now: () => this.clock.now(),
            signal: controller.signal,
            ...(this.deps.callbackPorts ? { ports: this.deps.callbackPorts } : {}),
            ...(this.deps.callbackTimeoutMs ? { timeoutMs: this.deps.callbackTimeoutMs } : {}),
          })
          const email = await this.identity(p, tokens.access).catch(() => undefined)
          const row: AccountRow = {
            id: rowId(p), kind: 'account', provider: p, services: wanted, ...(email ? { email } : prev?.email ? { email: prev.email } : {}),
            scopes: scopes.length ? scopes : spec.scopes, trustReads: prev?.trustReads === true, ...(prev?.trustRuleId ? { trustRuleId: prev.trustRuleId } : {}),
            status: 'signed_in', createdAt: prev?.createdAt ?? this.clock.now(), updatedAt: this.clock.now(),
          }
          this.put(row, { tokens, ...(own ? { client: own } : {}) })
          this.syncTools()
        } catch (e) {
          if (!(e instanceof IntegrationError)) this.lastError.set(p, 'The sign-in did not complete.')
          else if (e.code !== 'cancelled') this.lastError.set(p, e.message)
        } finally {
          opened()
          this.flows.delete(p)
        }
      })(),
    }
    this.flows.set(p, flow)
    await Promise.race([openedP, flow.done])
    const err = this.lastError.get(p)
    if (err && !this.flows.has(p)) throw new IntegrationError('auth_failed', err)
    return this.view(p)
  }

  cancel(p: WorkspaceProvider): AccountView {
    this.flows.get(p)?.cancel()
    return this.view(p)
  }

  /** Waits for a sign-in in progress (tests and "Connect" callers that want the final state). */
  async waitForSignIn(p: WorkspaceProvider): Promise<AccountView> {
    await this.flows.get(p)?.done
    return this.view(p)
  }

  async disconnect(p: WorkspaceProvider): Promise<{ account: AccountView; revoked: 'revoked' | 'unsupported' | 'failed' | 'none' }> {
    this.flows.get(p)?.cancel()
    const row = this.row(p)
    let revoked: 'revoked' | 'unsupported' | 'failed' | 'none' = 'none'
    if (row) {
      const secret = this.secretOf(row)
      const token = secret?.tokens.refresh ?? secret?.tokens.access
      const urls = this.deps.oauthUrls?.[p]
      if (token) revoked = await revoke({ revokeUrl: urls?.revokeUrl ?? (p === 'google' ? 'https://oauth2.googleapis.com/revoke' : undefined) }, token, this.deps.fetch ? { fetch: this.deps.fetch } : {})
      if (row.trustRuleId) this.deps.trustRules?.revoke(row.trustRuleId)
      this.repo().delete(row.id)
      this.secrets.forget(row.id)
    }
    this.lastError.delete(p)
    this.syncTools()
    return { account: this.view(p), revoked }
  }

  setTrustReads(p: WorkspaceProvider, trust: boolean): AccountView {
    const row = this.row(p)
    if (!row) throw new IntegrationError('not_connected', `Connect ${NAMES[p]} first.`)
    let trustRuleId = row.trustRuleId
    if (trust) trustRuleId = this.deps.trustRules?.allowReads(p) ?? trustRuleId
    else if (trustRuleId) {
      this.deps.trustRules?.revoke(trustRuleId)
      trustRuleId = undefined
    }
    const next: AccountRow = { ...row, trustReads: trust }
    if (trustRuleId) next.trustRuleId = trustRuleId
    else delete next.trustRuleId
    this.put(next)
    this.syncTools()
    return this.view(p)
  }

  private async identity(p: WorkspaceProvider, access: string): Promise<string | undefined> {
    const url = p === 'google' ? GOOGLE_USERINFO_URL : `${GRAPH}/me?$select=mail,userPrincipalName`
    const res = await httpJson(url, { ...(this.deps.fetch ? { fetch: this.deps.fetch } : {}), headers: { authorization: `Bearer ${access}` }, timeoutMs: 10_000 })
    if (!res.ok) return undefined
    const j = obj(res.json)
    const e = str(j.email ?? j.mail ?? j.userPrincipalName, 254)
    return /^[^\s@]+@[^\s@]+$/.test(e) ? e : undefined
  }

  // ---- tokens ---------------------------------------------------------------------------------------------------------

  /** Flags the account and tells the chat of that run, once per run (a refresh failure and the call that hit it are one event). */
  private readonly told = new Set<string>()
  private markNeedsReauth(p: WorkspaceProvider, runId?: string): void {
    const row = this.row(p)
    if (row && row.status !== 'needs_reauth') this.put({ ...row, status: 'needs_reauth' })
    const key = `${p}:${runId ?? ''}`
    if (this.told.has(key)) return
    this.told.add(key)
    if (this.told.size > 200) this.told.clear()
    this.deps.onAuthNeeded?.({ provider: p, name: NAMES[p], ...(runId ? { runId } : {}) })
  }

  /** A fresh access token (refreshed single-flight when it expires within a minute). A dead sign-in flags the account and throws `needs_reauth`. */
  async accessToken(p: WorkspaceProvider, runId?: string): Promise<string> {
    const row = this.row(p)
    if (!row || row.status !== 'signed_in') throw new IntegrationError('needs_reauth', 'Sign in again.')
    const secret = this.secretOf(row)
    if (!secret?.tokens) {
      this.markNeedsReauth(p, runId)
      throw new IntegrationError('needs_reauth', 'Sign in again.')
    }
    // GUARD U8 (the FIX17 mechanism, auth/rotating-pair.ts): one renewal at a time; the store is re-read before the refresh token is spent (another process may have renewed it); "already used" gets ONE re-read before the account is
    // flagged; a write the store refuses keeps the new pair in memory (logged once, no token) and is retried at the next call.
    const pair = this.pairOf(p)
    await pair.resync()
    try {
      return (await pair.get()).access
    } catch (e) {
      if (e instanceof RenewalRefused || (e instanceof IntegrationError && e.code === 'needs_reauth')) {
        this.markNeedsReauth(p, runId)
        throw new IntegrationError('needs_reauth', 'Sign in again.')
      }
      throw e
    }
  }

  /** The rotating sign-in of one provider: reads, writes and renews through the account row (the secret store keeps its own encryption). */
  private pairOf(p: WorkspaceProvider): RotatingPair<Tokens> {
    let pair = this.pairs.get(p)
    if (pair) return pair
    pair = createRotatingPair<Tokens>({
      read: () => { const row = this.row(p); return row ? this.secretOf(row)?.tokens : undefined },
      write: (tokens) => { const latest = this.row(p); if (latest) this.put(latest, { ...(this.secretOf(latest) ?? {}), tokens }) },
      renew: async (held) => {
        const row = this.row(p)
        const secret = row ? this.secretOf(row) : undefined
        if (!row || !secret || !held.refresh) throw new IntegrationError('needs_reauth', 'Sign in again.')
        const c = this.client(p, secret.client)
        if (!c) throw new IntegrationError('not_configured', 'Sign-in is not set up.')
        return refresh(this.spec(p, row.services, c), held.refresh, { ...(this.deps.fetch ? { fetch: this.deps.fetch } : {}), now: () => this.clock.now() })
      },
      isRefused: (e) => e instanceof IntegrationError && e.code === 'needs_reauth',
      access: (t) => t.access,
      renewal: (t) => t.refresh ?? '',
      expiresAt: (t) => t.expiresAt,
      now: () => this.clock.now(),
      onError: (message) => this.deps.log?.('warn', `${NAMES[p]}: ${message}`),
    })
    this.pairs.set(p, pair)
    return pair
  }

  private api(p: WorkspaceProvider, runId?: string): ApiClient {
    return createApiClient({ token: () => this.accessToken(p, runId), hosts: HOSTS[p], ...(this.deps.fetch ? { fetch: this.deps.fetch } : {}) })
  }

  // ---- tools ----------------------------------------------------------------------------------------------------------

  /** The tools of every signed-in account, as the runtime registers them. */
  tools(): AciraTool[] {
    const out: AciraTool[] = []
    for (const p of ['google', 'microsoft'] as WorkspaceProvider[]) {
      const row = this.row(p)
      if (!row || row.status !== 'signed_in') continue
      for (const op of this.opsFor(row)) out.push(this.buildTool(p, row, op))
    }
    return out
  }

  syncTools(): void {
    const reg = this.deps.registry
    if (!reg) return
    const want = new Map(this.tools().map((t) => [t.name, t]))
    for (const name of [...this.registered]) {
      if (!want.has(name)) {
        reg.unregisterTool(name)
        this.registered.delete(name)
      }
    }
    for (const [name, tool] of want) {
      reg.registerTool(tool, { replace: true })
      this.registered.add(name)
    }
  }

  private buildTool(p: WorkspaceProvider, row: AccountRow, op: WorkspaceOp): AciraTool {
    const name = connectorToolName(p, op.name)
    // Same rule as a server's own "read only" claim (mcp/client.ts effectOf): a read runs without asking only when the person trusts this account's reads.
    const effect: 'read' | 'write' = op.effect === 'read' && row.trustReads ? 'read' : 'write'
    let jsonSchema: Record<string, unknown>
    try {
      jsonSchema = z.toJSONSchema(op.schema as z.ZodType) as Record<string, unknown>
    } catch {
      jsonSchema = { type: 'object' }
    }
    const description = `[${NAMES[p]} account, external data] ${op.description}${op.notifies ? ' This reaches other people.' : ''}${op.effect === 'write' ? ' It changes the person\'s account, so the person is asked first.' : ''}`
    const schemaHash = toolSchemaHash({ name: op.name, description: op.description, inputSchema: jsonSchema, readOnlyHint: op.effect === 'read' })
    return {
      name,
      description,
      inputSchema: op.schema,
      effect,
      facts: async (_ctx, args): Promise<ActionFacts> => {
        const a = canonicalArgs(args, { declared: declaredKeys(jsonSchema) })
        return {
          tool: name,
          kind: 'connector',
          effect,
          origin: `mcp:${p}`,
          connector: {
            server: p,
            tool: op.name,
            readOnlyHint: effect === 'read',
            args: a.json,
            argValues: a.values,
            ...(a.shape ? { argShape: a.shape } : {}),
            schemaHash,
          },
        }
      },
      run: async (ctx, args): Promise<ToolResult> => refusalToSend(args) ?? this.call(p, op, args, ctx.signal, ctx.runId),
    }
  }

  private async call(p: WorkspaceProvider, op: WorkspaceOp, args: unknown, signal: AbortSignal, runId?: string): Promise<ToolResult> {
    const notSent = (code: 'invalid_args' | 'internal' | 'cancelled', message: string, retryable = false): ToolResult => ({ ok: false, delivery: 'not_sent', code, message, retryable })
    if (signal.aborted) return notSent('cancelled', 'Stopped.')
    const parsed = op.schema.safeParse(args)
    if (!parsed.success) {
      const i = parsed.error.issues[0]
      return notSent('invalid_args', `The arguments were not valid (${i?.path.join('.') || 'arguments'}: ${i?.message ?? 'invalid'}). Nothing was sent.`)
    }
    const row = this.row(p)
    if (!row || row.status !== 'signed_in') return notSent('internal', this.signInAgain(p))
    try {
      // the evidence file of the SHARE run that is calling, never of another run (the hook answers only for runs the share service started)
      const env: OpEnv = { evidence: async () => (runId ? this.deps.evidenceFor?.(runId) : undefined) }
      const data = await op.run(this.api(p, runId), parsed.data, signal, env)
      let text = JSON.stringify(data ?? { ok: true })
      if (text.length > MAX_RESULT_CHARS) text = `${text.slice(0, MAX_RESULT_CHARS)}\n[truncated]`
      // The vendor's words are untrusted data: `data.text` + `origin` make the dispatcher envelope and taint them.
      return { ok: true, delivery: 'done', data: { text, origin: `mcp:${p}` } }
    } catch (e) {
      if (signal.aborted) return { ok: false, delivery: op.effect === 'write' ? 'unknown' : 'not_sent', code: 'cancelled', message: 'Stopped.', retryable: false }
      if (e instanceof IntegrationError) {
        if (e.code === 'needs_reauth') {
          this.markNeedsReauth(p, runId)
          return notSent('internal', this.signInAgain(p))
        }
        // A refusal (permission, not found, bad request, size) means the vendor did not act; a timeout / network / 5xx on a write may have.
        const refused = ['forbidden', 'not_found', 'invalid', 'blocked_url', 'rate_limited', 'unsupported', 'too_large'].includes(e.code)
        return {
          ok: false,
          delivery: op.effect === 'write' && !refused ? 'unknown' : 'not_sent',
          code: e.code === 'timeout' || e.code === 'network' || e.code === 'vendor_error' ? 'timeout' : 'internal',
          message: `${NAMES[p]} ${refused ? `refused (${e.code.replace(/_/g, ' ')}): ${e.message}` : `did not answer${op.effect === 'write' ? '; check before trying again, it may have gone through' : ''}`}.`,
          retryable: op.effect === 'read' || e.code === 'rate_limited',
        }
      }
      this.deps.log?.('warn', 'workspace call failed', { provider: p, tool: op.name, error: safeMessage(e) })
      return { ok: false, delivery: op.effect === 'write' ? 'unknown' : 'not_sent', code: 'internal', message: `${NAMES[p]} could not do that.`, retryable: op.effect === 'read' }
    }
  }

  private signInAgain(p: WorkspaceProvider): string {
    return `${NAMES[p]} needs you to sign in again. Ask the person to open Settings > Integrations and press Connect for ${NAMES[p]}; nothing was sent.`
  }

  dispose(): void {
    for (const f of this.flows.values()) f.cancel()
  }
}
