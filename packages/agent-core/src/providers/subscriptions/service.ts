// SPDX-License-Identifier: AGPL-3.0-or-later
// "Use your subscription": signs a person in to an AI plan they already pay for, keeps the credential encrypted (SecretBox,
// the same Electron safeStorage box API keys and connector tokens use; memory-only when the OS store is unavailable),
// refreshes it before it expires (one refresh at a time per subscription), signs out (revoking where the provider allows),
// and exposes it to the model factory and the provider list.
//
// A signed-in subscription is a provider row `sub-<id>` with `subscription: <id>`, so the default model, fallback chains,
// the investigator choice and the model picker treat it like any other provider. Credentials never reach the panel, a
// prompt, a log, replay, diagnostics or an MCP answer: the panel gets names, a masked account, the plan and a status only.

import type { SecretBox, Store } from '../../contracts'
import type { SettingsPort } from '../../core/settings'
import { subscriptionHidden } from '../../ours-only'
import { isSubscriptionId, kindForApi, type Endpoints, type SubscriptionCredential, type SubscriptionDef, type SubscriptionId, SUBSCRIPTION_IDS, SUBSCRIPTIONS } from './defs'
import { createDiagStore, renderDiagnostics, safeUrl, SignInTrace } from './diagnostics'
import { type AuthSource, forgetConversationConnections } from './fetch'
import { FLOWS, newInstallId, type SignInProgress } from './flows'
import { SignInLanding } from './landing'
import { setSubscriptionRuntime } from './model'
import { getUsageSink } from '../../usage/service'
import { diagLine, type FetchLike, SubscriptionError } from './oauth-util'
import { verifyConnection } from './verify'
import type { ModelFacts } from '../capabilities'

export const SUBSCRIPTION_PROVIDER_PREFIX = 'sub-'
export const subscriptionProviderId = (id: SubscriptionId): string => `${SUBSCRIPTION_PROVIDER_PREFIX}${id}`

interface SubscriptionRow {
  id: SubscriptionId
  /** SecretBox cipher of the credential JSON (absent when the OS store is unavailable: memory only). */
  cipher?: string
  account?: string
  plan?: string
  /** 'expired' after a refresh was refused: the row stays so the panel can say "Sign in again". */
  status: 'connected' | 'expired'
  models?: string[]
  /** EFFORT-FIX: what the provider's own model list said each model takes (levels, faster tier): kept so the menu is right offline too. */
  facts?: Record<string, ModelFacts>
  /** The sign-in check answered with a usage limit: shown up front for a while (it resets in hours, not days). */
  notice?: string
  noticeAt?: number
  connectedAt: number
  updatedAt: number
}

/** How long a limit notice from the sign-in check is still worth showing. */
const NOTICE_TTL_MS = 6 * 60 * 60_000

/** Provider row written for a signed-in subscription (shape of core/providers-service ProviderRow). */
interface ProviderRowLike {
  id: string
  kind: string
  model: string
  label?: string
  subscription?: string
  createdAt: number
  updatedAt: number
  [k: string]: unknown
}

export interface SubscriptionView {
  id: SubscriptionId
  name: string
  button: string
  plans: string
  planLabel: string
  recipient: string
  method: 'browser' | 'device'
  keyOnly: boolean
  enabled: boolean
  status: 'none' | 'pending' | 'connected' | 'expired' | 'error'
  account?: string
  plan?: string
  /** Connected, but the sign-in check found the plan's limit used up (or the model unavailable): the sentence to show first. */
  notice?: string
  providerId?: string
  pending?: SignInProgress
  error?: string
  errorCode?: string
}

export interface SubscriptionServiceDeps {
  store: Store
  secrets: SecretBox
  settings: SettingsPort
  /** Opens the provider's sign-in page (an Acira tab, else the system browser). Absent: the panel opens the URL itself. */
  openUrl?: (url: string) => void | Promise<void>
  /**
   * Opens a page in the person's SYSTEM browser. First-run setup asks for it (`subscriptions.signIn {via:'system'}`): while setup is open the browser's own
   * pages are hidden, so a sign-in page opened in a tab would load where nobody can see it. Absent: the tab (or `openUrl`) is used as always.
   */
  openExternal?: (url: string) => void | Promise<void>
  /**
   * The browser host's tabs (compose passes host.openTab / closeTab / activateTab / activeTab). When present the sign-in page opens in a
   * tab whose id is remembered, and after a successful (or cancelled) sign-in ONLY the tabs this sign-in opened are closed and the tab the
   * person was on is brought back, so the next task's site is not the sign-in page. Absent: `openUrl` is used and nothing is closed.
   */
  tabs?: {
    open(url: string, opts?: { afterTabId?: string; background?: boolean }): Promise<{ tabId: string }>
    /** The PERSON closed this tab (not a close() of ours): the sign-in it belongs to is cancelled. Returns the unsubscribe. */
    onClosed?(tabId: string, cb: () => void): () => void
    close(tabId: string): Promise<void>
    activate(tabId: string): Promise<void>
    active(): Promise<{ tabId: string } | undefined>
  }
  /**
   * R101 N8: first-run setup signs in inside a compact Acira window (`subscriptions.signIn {via:'window'}`): the setup card is on screen and the browser behind it is inert, so
   * a tab would load where nobody can see it. `open` makes the window and answers its id; `close` closes it (and gives the focus back to the setup window); `onClosed` fires
   * when the PERSON closes it. A window that cannot open falls back to the system browser (`openExternal`).
   */
  windows?: {
    open(url: string): Promise<{ windowId: string }>
    close(windowId: string): Promise<void>
    onClosed(windowId: string, cb: () => void): () => void
  }
  fetch?: FetchLike
  env?: Record<string, string | undefined>
  now?: () => number
  appName?: string
  onError?(where: string, error: unknown): void
  /** OpenRouter's sign-in yields a key: saved as an ordinary OpenRouter provider (compose binds providers.save). */
  saveKeyProvider?: (payload: { kind: string; apiKey: string; label?: string }) => Promise<{ id?: string } | unknown> | { id?: string } | unknown
  /**
   * Called when what the person sees as "connected" changed: a sign-in finished (connected, failed or cancelled) or a subscription was signed
   * out. The shell uses it to refresh every surface (the panel's model chip, Settings, first-run setup) from the same store, without a restart.
   */
  onChange?(change: { id: SubscriptionId; status: 'connected' | 'failed' | 'cancelled' | 'signed-out' }): void
  /** How long the browser's "connected" page stays up before the tab or window this sign-in opened is closed (ms, default 1200). */
  landingLingerMs?: number
  /** How long a sign-in WINDOW shows the failed page (with its Close button) before it closes itself (ms, default 4000). A failed sign-in TAB stays until its button is pressed. */
  failedWindowLingerMs?: number
  /** Test seams. */
  endpoints?: Partial<Record<SubscriptionId, Partial<Endpoints>>>
  callbackPorts?: Partial<Record<SubscriptionId, number[]>>
  pollSleep?: (ms: number, signal: AbortSignal) => Promise<void>
  minPollIntervalMs?: number
}

interface Pending {
  controller: AbortController
  progress: SignInProgress
  paste: (text: string) => void
  error?: { code: string; message: string }
  done: Promise<void>
  ready: Promise<void>
  /** What the browser's landing page (the loopback redirect) shows: settled from the real result. */
  landing: SignInLanding
  /** Tabs THIS sign-in opened (the only ones it may close) and the tab the person was on before. */
  openedTabs: string[]
  returnTo?: string
  /** The compact sign-in window (setup), and the handlers to drop when it is closed by us. */
  windowId?: string
  closing?: boolean
  unsubs: Array<() => void>
}

const FLAG_SETTING = 'subscriptionFlags'

export function createSubscriptionService(deps: SubscriptionServiceDeps) {
  const now = deps.now ?? Date.now
  const env = deps.env ?? process.env
  const baseFetch: FetchLike = deps.fetch ?? ((input, init) => fetch(input, init))
  const repo = deps.store.repo<SubscriptionRow>('subscriptions')
  const providerRepo = deps.store.repo<ProviderRowLike>('providers')
  /** "Sign-in details": the local record of what each sign-in, refresh and refused request did (diagnostics.ts). Facts only, never a secret. */
  const diag = createDiagStore(deps.store, now)
  /** Decrypted credentials of this session (and the only copy when the OS store is unavailable). */
  const live = new Map<SubscriptionId, SubscriptionCredential>()
  const refreshing = new Map<SubscriptionId, Promise<SubscriptionCredential>>()
  const pending = new Map<SubscriptionId, Pending>()
  const failures = new Map<SubscriptionId, { code: string; message: string }>()

  const endpoints = (id: SubscriptionId): Endpoints => ({ ...SUBSCRIPTIONS[id].endpoints, ...(deps.endpoints?.[id] ?? {}) }) as Endpoints

  function enabled(id: SubscriptionId): boolean {
    const envKey = `ACIRA_SUB_${id.toUpperCase().replace(/-/g, '_')}`
    if (env[envKey] === '0' || env[envKey] === 'false' || env.ACIRA_SUBSCRIPTIONS === '0') return false
    const flags = deps.settings.get<Record<string, unknown> | null>(FLAG_SETTING, null)
    return !(flags && typeof flags === 'object' && flags[id] === false)
  }

  function installId(): string {
    const v = deps.settings.get<string | null>('installId', null)
    if (typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v)) return v
    const id = newInstallId()
    deps.settings.set('installId', id)
    return id
  }

  function save(id: SubscriptionId, cred: SubscriptionCredential, models?: string[], notice?: string | null): string | undefined {
    const t = now()
    const prev = repo.get(id)
    // `notice`: a string sets it, null clears it, undefined (a token refresh) keeps what is there
    const keep = notice === undefined ? (prev?.notice ? { notice: prev.notice, ...(prev.noticeAt ? { noticeAt: prev.noticeAt } : {}) } : {}) : notice ? { notice, noticeAt: t } : {}
    const row: SubscriptionRow = {
      id,
      status: 'connected',
      connectedAt: prev?.status === 'connected' ? prev.connectedAt : t,
      updatedAt: t,
      ...keep,
      ...(cred.account ? { account: cred.account } : prev?.account ? { account: prev.account } : {}),
      ...(cred.plan ? { plan: cred.plan } : prev?.plan ? { plan: prev.plan } : {}),
      ...(prev?.facts ? { facts: prev.facts } : {}),
      ...((models ?? cred.models ?? prev?.models) ? { models: (models ?? cred.models ?? prev?.models)!.slice(0, 200) } : {}),
    }
    let cipher: string | undefined
    if (deps.secrets.available()) {
      cipher = deps.secrets.encrypt(JSON.stringify(cred))
      row.cipher = cipher
    }
    live.set(id, cred)
    repo.put(row)
    return cipher
  }

  /**
   * FIX17: a refresh token is SINGLE USE at the provider, so the pair a refresh returns is the only copy that can ever be refreshed again. It is written to the store (one
   * SQLite statement = one transaction, `synchronous = FULL`: on disk when `put` returns) and read back BEFORE `credential()` hands it to anyone. The store may refuse
   * (disk full, locked file): the running session keeps the pair in `live`, the refusal is logged once WITHOUT any token, and the write is retried at the next use. `unsaved`
   * holds only the id and why, never a token.
   */
  const unsaved = new Map<SubscriptionId, 'no-store' | 'write-failed'>()

  const scrub = (text: string): string => {
    let out = text
    for (const c of live.values()) for (const v of [c.access, c.refresh]) if (v && v.length >= 6) out = out.split(v).join('[redacted]')
    return out.slice(0, 120)
  }

  function persistRenewed(id: SubscriptionId, cred: SubscriptionCredential): void {
    live.set(id, cred)
    try {
      const written = save(id, cred)
      if (written !== undefined && repo.get(id)?.cipher !== written) throw new Error('the stored copy is not the one just written')
      if (written === undefined) unsaved.set(id, 'no-store') // no OS secret store right now: memory only (as at sign-in); written as soon as one is available
      else unsaved.delete(id)
    } catch (error) {
      if (unsaved.get(id) !== 'write-failed') deps.onError?.('subscriptions.persist', new Error(`${SUBSCRIPTIONS[id].name}: the renewed sign-in could not be written to the store (${scrub(error instanceof Error ? error.message : String(error))}); it stays in memory and is written again at the next use`))
      unsaved.set(id, 'write-failed')
    }
  }

  /**
   * The stored pair when it is NEWER than `than` (a later expiry and a different access token): another process, or an earlier run of this one, renewed it. Reads the store
   * itself, never the in-memory copy. Undefined when there is none, it is the same pair, or it cannot be read (logged without any value).
   */
  function newerStored(id: SubscriptionId, than: SubscriptionCredential): SubscriptionCredential | undefined {
    try {
      const row = repo.get(id)
      if (!row?.cipher || row.status !== 'connected') return undefined
      const stored = JSON.parse(deps.secrets.decrypt(row.cipher)) as SubscriptionCredential
      if (!stored || typeof stored.access !== 'string' || stored.access === than.access) return undefined
      return typeof stored.expires === 'number' && stored.expires > than.expires ? stored : undefined
    } catch {
      deps.onError?.('subscriptions.reread', new Error(`${SUBSCRIPTIONS[id].name}: the stored sign-in could not be read`))
      return undefined
    }
  }

  /** A pair read from the store replaces the in-memory one (the store already holds it: nothing to write). */
  function adopt(id: SubscriptionId, stored: SubscriptionCredential): SubscriptionCredential {
    live.set(id, stored)
    unsaved.delete(id)
    return stored
  }

  /** A pair the store refused earlier is written again at the next use, unless the store has meanwhile been given a newer one by someone else. */
  function retryUnsaved(id: SubscriptionId): void {
    if (!unsaved.has(id)) return
    const cred = live.get(id)
    if (!cred) {
      unsaved.delete(id)
      return
    }
    if (!deps.secrets.available()) return
    const other = newerStored(id, cred)
    if (other) adopt(id, other)
    else persistRenewed(id, cred)
  }

  function load(id: SubscriptionId): SubscriptionCredential | undefined {
    const hit = live.get(id)
    if (hit) return hit
    const row = repo.get(id)
    if (!row?.cipher || row.status !== 'connected') return undefined
    try {
      const cred = JSON.parse(deps.secrets.decrypt(row.cipher)) as SubscriptionCredential
      if (!cred || typeof cred.access !== 'string') return undefined
      live.set(id, cred)
      return cred
    } catch (error) {
      deps.onError?.('subscriptions.decrypt', error)
      return undefined
    }
  }

  function markExpired(id: SubscriptionId): void {
    live.delete(id)
    unsaved.delete(id)
    const row = repo.get(id)
    if (row) repo.put({ id: row.id, status: 'expired', connectedAt: row.connectedAt, updatedAt: now(), ...(row.account ? { account: row.account } : {}), ...(row.plan ? { plan: row.plan } : {}) })
  }

  const usable = (c: SubscriptionCredential): boolean => c.expires === 0 || now() < c.expires

  /**
   * A fresh credential. One refresh at a time per subscription (callers in this process share the one in flight); a refused refresh marks it "sign in again".
   * FIX17: the refresh token is single use at the provider, so (1) the new pair is written to the store before it is returned, (2) the store is re-read before the old
   * token is spent (a second process, or an earlier run, may have renewed it) and (3) once more when the provider says the token was already used; a different, newer
   * pair there is used and the connection carries on silently. `stale` is the access token the model service just refused: when it is no longer the current one, a
   * refresh already happened and nothing is spent.
   */
  async function credential(id: SubscriptionId, opts: { force?: boolean; stale?: string } = {}): Promise<SubscriptionCredential> {
    if (!enabled(id)) throw new SubscriptionError('disabled', `${SUBSCRIPTIONS[id].name} sign-in is turned off.`)
    let cred = load(id)
    if (!cred) throw new SubscriptionError('signed_out', `Sign in to ${SUBSCRIPTIONS[id].name} again.`)
    if (unsaved.has(id)) {
      retryUnsaved(id)
      cred = live.get(id) ?? cred
    }
    if (opts.force && opts.stale !== undefined && cred.access !== opts.stale && usable(cred)) return cred
    if (!opts.force && usable(cred)) return cred
    const flow = FLOWS[id]
    if (!flow.refresh) {
      if (opts.force) {
        markExpired(id)
        throw new SubscriptionError('signed_out', `Sign in to ${SUBSCRIPTIONS[id].name} again.`)
      }
      return cred
    }
    const inflight = refreshing.get(id)
    if (inflight) return inflight
    const start = cred
    const run = async (): Promise<SubscriptionCredential> => {
      // a refresh that works leaves no record (it happens every hour); one that fails keeps its steps
      const trace = new SignInTrace(id, 'refresh', now)
      let spent = start // the pair this attempt presents to the provider
      try {
        const other = newerStored(id, start)
        if (other) {
          adopt(id, other)
          if (usable(other) && other.access !== (opts.force ? (opts.stale ?? start.access) : undefined)) return other // already renewed elsewhere: nothing is spent
          spent = other
        }
        const next = await flow.refresh!(spent, { fetch: trace.fetch(baseFetch), ep: endpoints(id), now })
        persistRenewed(id, next)
        return next
      } catch (error) {
        if (error instanceof SubscriptionError && error.code === 'signed_out') {
          // "already used" (or any refusal of the token): ONE re-read of the store. A different, newer pair there is what a concurrent run left; use it, no loop, no card.
          const other = newerStored(id, spent)
          if (other) return adopt(id, other)
        }
        trace.end('failed', error instanceof Error ? error.message : String(error))
        diag.keep(trace.attempt)
        if (error instanceof SubscriptionError && (error.code === 'signed_out' || error.code === 'not_eligible')) markExpired(id)
        logFailure('subscriptions.refresh', id, error)
        throw error
      }
    }
    // the entry leaves the map when the job settles, and only its own (a job that ends without waiting must not leave itself behind)
    const job: Promise<SubscriptionCredential> = run().finally(() => {
      if (refreshing.get(id) === job) refreshing.delete(id)
    })
    refreshing.set(id, job)
    return job
  }

  const authOf = (id: SubscriptionId): AuthSource | undefined => (enabled(id) && (live.has(id) || repo.get(id)?.status === 'connected') ? { get: (o) => credential(id, o) } : undefined)

  /** One log line per failed step: which flow, which step, the HTTP status and the provider's error code / type. Never a token or a body. */
  const logFailure = (where: string, id: SubscriptionId, error: unknown): void => {
    const diag = error instanceof SubscriptionError ? error.diag : undefined
    const message = error instanceof Error ? error.message : String(error)
    deps.onError?.(where, new Error(`${diagLine(id, diag)} ${message}`))
  }

  setSubscriptionRuntime({
    auth: authOf,
    endpoints,
    onFailure: (id, f) => noteRefused(id, f),
  })

  /** A model request was refused: one log line, and the same facts in the sign-in details (which model service, which status, the provider's own code): "signed in, but every task fails" shows up there. */
  function noteRefused(id: string, f: { status?: number; code?: string; type?: string }): void {
    logFailure('subscriptions.chat', id as SubscriptionId, new SubscriptionError('unknown', 'the model service refused a request', { step: 'chat', status: f.status, ...(f.code ? { code: f.code } : {}), ...(f.type ? { type: f.type } : {}) }))
    if (isSubscriptionId(id)) diag.use(id, 'a model request was refused', { host: safeUrl(SUBSCRIPTIONS[id].endpoints.api ?? '').host, ...(f.status !== undefined ? { status: f.status } : {}), ...(f.code ? { code: f.code } : f.type ? { code: f.type } : {}) })
  }

  function upsertProvider(def: SubscriptionDef, model?: string): string {
    const pid = subscriptionProviderId(def.id)
    const prev = providerRepo.get(pid)
    const t = now()
    const m = model ?? prev?.model ?? def.defaultModel
    providerRepo.put({ ...(prev ?? {}), id: pid, kind: kindForApi(def.apiOf(m)), model: m, label: def.name, subscription: def.id, createdAt: prev?.createdAt ?? t, updatedAt: t })
    if (!deps.settings.get<string | null>('defaultProviderId', null)) deps.settings.set('defaultProviderId', pid)
    return pid
  }

  function removeProvider(id: SubscriptionId): void {
    const pid = subscriptionProviderId(id)
    providerRepo.delete(pid)
    if (deps.settings.get<string | null>('defaultProviderId', null) === pid) {
      const next = providerRepo.list().sort((a, b) => a.createdAt - b.createdAt)[0]
      deps.settings.set('defaultProviderId', next?.id ?? null)
    }
    // forget the investigator / chain choices that pointed at it
    const inv = deps.settings.get<{ providerId?: string } | null>('investigator', null)
    if (inv?.providerId === pid) deps.settings.set('investigator', null)
  }

  function view(id: SubscriptionId): SubscriptionView {
    const def = SUBSCRIPTIONS[id]
    const row = repo.get(id)
    const p = pending.get(id)
    const failure = failures.get(id)
    // A key-only sign-in (OpenRouter) leaves no credential row of its own: the key lives in an ordinary provider, so a saved row IS "connected"
    // (it used to read "Sign-in expired" right after a successful OpenRouter sign-in: no cipher, nothing live).
    const connectedRow = row?.status === 'connected' && (def.keyOnly || live.has(id) || !!row.cipher)
    const status: SubscriptionView['status'] = p ? 'pending' : connectedRow ? 'connected' : row?.status === 'expired' || (row && !def.keyOnly && !row.cipher && !live.has(id)) ? 'expired' : failure ? 'error' : 'none'
    return {
      id,
      name: def.name,
      button: def.button,
      plans: def.plans,
      planLabel: def.planLabel,
      recipient: def.recipient,
      method: def.method,
      keyOnly: !!def.keyOnly,
      enabled: enabled(id),
      status,
      ...(row?.account ? { account: row.account } : {}),
      ...(row?.plan ? { plan: row.plan } : {}),
      ...(status === 'connected' && row?.notice && now() - (row.noticeAt ?? 0) < NOTICE_TTL_MS ? { notice: row.notice } : {}),
      ...(row && !def.keyOnly ? { providerId: subscriptionProviderId(id) } : {}),
      ...(p ? { pending: { ...p.progress } } : {}),
      ...(failure && !p ? { error: failure.message, errorCode: failure.code } : {}),
    }
  }

  /** The person closed the sign-in window or tab before it finished: the sign-in ends and leaves nothing behind. Nobody failed, so no surface says so. */
  function closedByPerson(id: SubscriptionId, entry: Pending): void {
    if (entry.closing || pending.get(id) !== entry) return
    entry.controller.abort()
  }

  async function signIn(id: SubscriptionId, opts: { external?: boolean; window?: boolean } = {}): Promise<SubscriptionView> {
    if (!enabled(id)) throw new SubscriptionError('disabled', `${SUBSCRIPTIONS[id].name} sign-in is turned off.`)
    pending.get(id)?.controller.abort()
    failures.delete(id)
    const def = SUBSCRIPTIONS[id]
    const controller = new AbortController()
    let paste!: (t: string) => void
    const pasted = new Promise<string>((resolve) => {
      paste = resolve
    })
    let markReady!: () => void
    const ready = new Promise<void>((r) => {
      markReady = r
    })
    const landing = new SignInLanding(def.name.replace(/\s*\(Codex\)$/i, '')) // the person knows it as "ChatGPT" (the Codex route is the one visible ChatGPT), as the card and Settings say
    const entry: Pending = { controller, progress: {}, paste: (t) => paste(t), done: Promise.resolve(), ready, landing, openedTabs: [], unsubs: [] }
    pending.set(id, entry)
    const ep = endpoints(id)
    // "Sign-in details": every request this attempt makes (host, status, the provider's error code) and every step the receiver sees is recorded, facts only
    const trace = diag.begin(id, 'sign-in')
    trace.step('sign-in started', { note: `${def.method === 'device' ? 'device code' : 'browser'} sign-in${opts.window ? ' in a sign-in window' : opts.external ? ' in the system browser' : ' in a tab'}` })
    const tfetch = trace.fetch(baseFetch)
    entry.done = (async () => {
      let outcome: 'connected' | 'failed' | 'cancelled' = 'cancelled'
      try {
        const cred = await FLOWS[id].signIn({
          fetch: tfetch,
          signal: controller.signal,
          ep,
          landing,
          trace,
          open: async (url) => {
            if (opts.window && deps.windows) {
              try {
                const w = await deps.windows.open(url)
                entry.windowId = w.windowId
                landing.closeLabel = 'Close'
                landing.holdMs = 20_000
                landing.onCloseRequested(() => void closeSignInTabs(entry))
                entry.unsubs.push(deps.windows.onClosed(w.windowId, () => closedByPerson(id, entry)))
                return
              } catch (error) {
                deps.onError?.('subscriptions.openWindow', error)
                // the window could not open: the system browser is the fallback (setup hides the browser's own pages)
                if (deps.openExternal) {
                  try {
                    await deps.openExternal(url)
                    return
                  } catch (inner) {
                    deps.onError?.('subscriptions.openExternal', inner)
                  }
                }
              }
            }
            if (opts.external && deps.openExternal) {
              try {
                await deps.openExternal(url)
                return
              } catch (error) {
                deps.onError?.('subscriptions.openExternal', error)
              }
            }
            if (deps.tabs) {
              try {
                // remember where the person was, open the page in a tab whose id we keep (the only tab this sign-in may close later)
                if (entry.returnTo === undefined) entry.returnTo = (await deps.tabs.active().catch(() => undefined))?.tabId
                // next to the tab the person is on, in front; the failed page's button and the person closing the tab both end the sign-in
                const opened = (await deps.tabs.open(url, { ...(entry.returnTo ? { afterTabId: entry.returnTo } : {}), background: false })).tabId
                entry.openedTabs.push(opened)
                landing.holdMs = 20_000
                landing.onCloseRequested(() => void closeSignInTabs(entry))
                const off = deps.tabs.onClosed?.(opened, () => closedByPerson(id, entry))
                if (off) entry.unsubs.push(off)
                return
              } catch (error) {
                deps.onError?.('subscriptions.openTab', error)
              }
            }
            try {
              await deps.openUrl?.(url)
            } catch (error) {
              deps.onError?.('subscriptions.open', error)
            }
          },
          progress: (pr) => {
            entry.progress = { ...entry.progress, ...pr }
            markReady()
          },
          pasted,
          installId: installId(),
          appName: deps.appName ?? 'Acira',
          ...(deps.callbackPorts?.[id] ? { ports: deps.callbackPorts[id] } : {}),
          ...(deps.pollSleep ? { pollSleep: deps.pollSleep } : {}),
          ...(deps.minPollIntervalMs !== undefined ? { minPollIntervalMs: deps.minPollIntervalMs } : {}),
          now,
        })
        if (pending.get(id) !== entry) return
        if (def.keyOnly) {
          // OpenRouter: the result is an API key -> an ordinary provider with an encrypted key
          if (!deps.saveKeyProvider) throw new SubscriptionError('unknown', 'Could not save the OpenRouter key in this build.')
          await deps.saveKeyProvider({ kind: 'openrouter', apiKey: cred.access, label: 'OpenRouter' })
          repo.put({ id, status: 'connected', connectedAt: now(), updatedAt: now(), account: 'key saved' })
          outcome = 'connected'
          landing.connected('Your OpenRouter key was saved on this computer.')
          await closeSignInTabsAfter(entry)
          return
        }
        trace.step('signed in; checking the account with the provider', { note: `${cred.account ? 'account: shown masked' : 'no account name'}${cred.plan ? `; plan: ${cred.plan}` : ''}; refresh token: ${cred.refresh ? 'yes' : 'no'}; account id: ${cred.accountId ? 'yes' : 'no'}` })
        let models = cred.models
        if (!models && FLOWS[id].listModels) models = await FLOWS[id].listModels!(cred, { fetch: tfetch, ep, now, signal: controller.signal }).catch(() => undefined)
        // "Connected" only after the model service itself answered a real request with this token (ChatGPT, Claude, xAI, Kimi, Qwen, Meta). A refusal throws, and
        // nothing is saved; a used-up limit is connected, with that sentence shown first.
        const verified = await verifyConnection(id, cred, { fetch: tfetch, ep, signal: controller.signal, ...(models ? { models } : {}) })
        if (pending.get(id) !== entry) return
        save(id, cred, models, verified?.notice ?? null)
        upsertProvider(def, verified?.model ?? pickModel(def, models))
        outcome = 'connected'
        trace.end('connected', verified?.notice ? `Connected. ${verified.notice}` : 'Connected: the provider answered a real request with this sign-in.')
        // the page the person's browser is on says so only now, from this real result
        landing.connected([cred.account ? `Signed in as ${cred.account}` : '', cred.plan ? `${cred.plan} plan` : '', verified?.notice ?? ''].filter(Boolean).join(' · ') || undefined)
        await closeSignInTabsAfter(entry)
      } catch (error) {
        const cancelled = error instanceof SubscriptionError && error.code === 'cancelled'
        outcome = cancelled ? 'cancelled' : 'failed'
        trace.end(cancelled ? 'cancelled' : 'failed', error instanceof Error ? error.message : String(error))
        if (pending.get(id) === entry && !cancelled) {
          // a sign-in nobody finished in time (the page's time limit, the code's own) leaves nothing either: only a real refusal is kept, with its reason
          const timeOver = error instanceof SubscriptionError && (error.code === 'timeout' || error.code === 'expired')
          if (!timeOver) failures.set(id, error instanceof SubscriptionError ? { code: error.code, message: error.message } : { code: 'unknown', message: `${def.name} sign-in failed. Try again.` })
          logFailure('subscriptions.signIn', id, error)
        }
        // the page the person's browser is on says what happened and why (the same words Settings shows)
        // a failed sign-in WINDOW shows the failed page for a moment (its Close button works), then closes itself; a failed TAB stays until its button is pressed
        if (!cancelled && entry.windowId) setTimeout(() => void closeSignInTabs(entry), deps.failedWindowLingerMs ?? 4000).unref?.()
        // a failure while the person's tab still shows the PROVIDER's page (a device-code page that will never be approved, a login nobody finished before the time ran out) leaves that page useless and hides
        // the explanation (it is in the surface the person started from): the tab closes and the focus goes back there. A tab that is on Acira's own result page keeps it (its button ends it).
        else if (!cancelled && !landing.shown && entry.openedTabs.length > 0) void closeSignInTabs(entry)
        landing.failed(error instanceof SubscriptionError ? error.message : `${def.name} sign-in failed. Try again.`, error instanceof SubscriptionError ? error.code : undefined)
      } finally {
        // an attempt that ended in none of the ways above (replaced by a newer sign-in, or the keyOnly path) is closed as well
        if (trace.attempt.outcome === 'running') trace.end(outcome === 'connected' ? 'connected' : 'cancelled', outcome === 'connected' ? undefined : 'The sign-in ended before it finished (cancelled, or replaced by a new attempt).')
        const mine = pending.get(id) === entry
        if (mine) pending.delete(id)
        landing.failed('This sign-in ended before it finished. Start again from Acira.', 'cancelled')
        markReady()
        if (mine) deps.onChange?.({ id, status: outcome })
      }
    })()
    // Answer once the page is open / the device code is known (or the flow already ended), so the panel can show it.
    await Promise.race([ready, new Promise((r) => setTimeout(r, 15_000))])
    return view(id)
  }

  /**
   * After a successful or cancelled sign-in: close ONLY the tabs this sign-in opened, then bring back the tab the person was on, but only
   * when a sign-in tab was the one in front (a tab they picked themselves meanwhile keeps the focus). A failed sign-in leaves its page open.
   */
  async function closeSignInTabs(entry: Pending): Promise<void> {
    // the sign-in window (setup): closed by us, so its own "closed by the person" handler stays quiet
    if (entry.windowId && deps.windows) {
      const windowId = entry.windowId
      entry.windowId = undefined
      entry.closing = true
      for (const off of entry.unsubs.splice(0)) off()
      await deps.windows.close(windowId).catch((error) => deps.onError?.('subscriptions.closeWindow', error))
    }
    const tabs = deps.tabs
    if (!tabs || entry.openedTabs.length === 0) return
    entry.closing = true
    for (const off of entry.unsubs.splice(0)) off()
    const ids = entry.openedTabs.splice(0)
    try {
      const front = (await tabs.active().catch(() => undefined))?.tabId
      for (const t of ids) await tabs.close(t).catch(() => undefined)
      if (entry.returnTo && !ids.includes(entry.returnTo) && (!front || ids.includes(front))) await tabs.activate(entry.returnTo).catch(() => undefined)
    } catch (error) {
      deps.onError?.('subscriptions.closeTabs', error)
    }
  }

  /**
   * After a successful sign-in: when the person's browser landed on the "connected" page, leave it up for a moment (so they read it), then
   * close the sign-in tab. Without a landing page the tab closes at once.
   */
  async function closeSignInTabsAfter(entry: Pending): Promise<void> {
    const wait = entry.landing.shown ? (deps.landingLingerMs ?? 1200) : 0
    if (wait <= 0) return closeSignInTabs(entry)
    setTimeout(() => void closeSignInTabs(entry), wait).unref?.()
  }

  /** The model to preselect: the catalog default when the account offers it, else the account's first. */
  function pickModel(def: SubscriptionDef, models: string[] | undefined): string {
    if (!models || models.length === 0 || models.includes(def.defaultModel)) return def.defaultModel
    return def.models.find((m) => models.includes(m.id))?.id ?? models[0]
  }

  async function signOut(id: SubscriptionId): Promise<void> {
    pending.get(id)?.controller.abort()
    pending.delete(id)
    failures.delete(id)
    const cred = load(id)
    const row = repo.get(id)
    if (cred && FLOWS[id].revoke) await FLOWS[id].revoke!(cred, { fetch: baseFetch, ep: endpoints(id), now }).catch(() => undefined)
    live.delete(id)
    unsaved.delete(id)
    refreshing.delete(id)
    forgetConversationConnections(id) // SPEED2: whoever signs in next never continues this sign-in's conversation ids
    getUsageSink()?.clear(subscriptionProviderId(id)) // USAGE: what the plan reported is gone with the sign-in
    if (row?.cipher) (deps.secrets as SecretBox & { forget?(c: string): void }).forget?.(row.cipher)
    repo.delete(id)
    if (!SUBSCRIPTIONS[id].keyOnly) removeProvider(id)
    deps.onChange?.({ id, status: 'signed-out' })
  }

  /** Models for the picker: the account's live list when the provider has one, else the catalog. */
  async function models(id: SubscriptionId): Promise<string[]> {
    const def = SUBSCRIPTIONS[id]
    const flow = FLOWS[id]
    const row = repo.get(id)
    if (flow.listModels) {
      try {
        const cred = await credential(id)
        let facts: Record<string, ModelFacts> | undefined
        const listed = await flow.listModels(cred, { fetch: baseFetch, ep: endpoints(id), now, onFacts: (f) => (facts = f) })
        if (listed && listed.length) {
          if (row) repo.put({ ...row, models: listed.slice(0, 200), ...(facts && Object.keys(facts).length ? { facts } : {}), updatedAt: now() })
          return listed
        }
      } catch {
        /* the catalog below */
      }
    }
    if (row?.models?.length) return row.models
    return def.models.map((m) => m.id)
  }

  /** Every token value known in this session (scrubbing logs and errors; called for every page text, so it reads the store once). */
  let hydrated = false
  function secretValues(): string[] {
    if (!hydrated) {
      hydrated = true
      for (const id of SUBSCRIPTION_IDS) if (!live.has(id) && repo.get(id)?.cipher) load(id)
    }
    const out: string[] = []
    for (const c of live.values()) {
      if (c.access) out.push(c.access)
      if (c.refresh) out.push(c.refresh)
    }
    return out
  }

  const idOf = (payload: unknown): SubscriptionId => {
    const id = (payload as { id?: unknown } | undefined)?.id
    if (!isSubscriptionId(id)) throw new SubscriptionError('unknown', 'Which subscription?')
    return id
  }

  const ipc = {
    'subscriptions.list': async (): Promise<{ subscriptions: SubscriptionView[] }> => ({ subscriptions: SUBSCRIPTION_IDS.filter((id) => enabled(id) && !subscriptionHidden(id)).map(view) }),
    'subscriptions.signIn': async (payload: unknown): Promise<SubscriptionView> => signIn(idOf(payload), { external: (payload as { via?: unknown } | undefined)?.via === 'system', window: (payload as { via?: unknown } | undefined)?.via === 'window' }),
    'subscriptions.paste': async (payload: unknown): Promise<SubscriptionView> => {
      const id = idOf(payload)
      const code = (payload as { code?: unknown }).code
      const p = pending.get(id)
      if (!p) throw new SubscriptionError('expired', 'That sign-in already ended. Start again.')
      if (typeof code !== 'string' || !code.trim() || code.length > 4096) throw new SubscriptionError('invalid_response', 'Paste the code or the address shown after you signed in.')
      p.paste(code)
      await Promise.race([p.done, new Promise((r) => setTimeout(r, 20_000))])
      return view(id)
    },
    'subscriptions.cancel': async (payload: unknown): Promise<SubscriptionView> => {
      const id = idOf(payload)
      const p = pending.get(id)
      p?.controller.abort()
      pending.delete(id)
      if (p) {
        await closeSignInTabs(p)
        deps.onChange?.({ id, status: 'cancelled' })
      }
      return view(id)
    },
    'subscriptions.signOut': async (payload: unknown): Promise<{ ok: true }> => {
      await signOut(idOf(payload))
      return { ok: true }
    },
    /** "Sign-in details" (Settings > Model, the provider's "..." menu; the failed sign-in screen): what the last attempts did, as plain text with Copy. Facts only. */
    'subscriptions.details': async (payload: unknown): Promise<{ id: SubscriptionId; name: string; attempts: number; text: string }> => {
      const id = idOf(payload)
      const attempts = diag.attempts(id)
      return { id, name: SUBSCRIPTIONS[id].name, attempts: attempts.length, text: renderDiagnostics(SUBSCRIPTIONS[id].name, attempts, { name: deps.appName ?? 'Acira', platform: process.platform }) }
    },
  }

  return {
    ipc,
    view,
    signIn,
    signOut,
    models,
    credential,
    endpoints,
    enabled,
    secretValues,
    /** A model request of this subscription was refused (the model layer reports it; tests too). */
    noteRefused,
    /** Waits for an ongoing sign-in to end (tests). */
    settled: async (id: SubscriptionId): Promise<void> => {
      await pending.get(id)?.done
    },
    /** Port for the provider service. */
    port: {
      models: (id: string) => (isSubscriptionId(id) ? models(id) : Promise.resolve([])),
      /** EFFORT-FIX: what the provider's own list said each model takes, as last read (empty before the first read). */
      modelFacts: (id: string): Record<string, ModelFacts> => (isSubscriptionId(id) ? repo.get(id)?.facts ?? {} : {}),
      signOut: (id: string) => (isSubscriptionId(id) ? signOut(id) : Promise.resolve()),
      investigatorModel: (id: string) => (isSubscriptionId(id) ? SUBSCRIPTIONS[id].investigatorModel : undefined),
      describe: (id: string) => {
        if (!isSubscriptionId(id)) return undefined
        const v = view(id)
        return { id, name: v.name, planLabel: v.planLabel, status: v.status, ...(v.account ? { account: v.account } : {}), ...(v.plan ? { plan: v.plan } : {}) }
      },
      secrets: secretValues,
    },
    dispose: () => {
      for (const p of pending.values()) p.controller.abort()
      pending.clear()
    },
  }
}

export type SubscriptionService = ReturnType<typeof createSubscriptionService>
export type SubscriptionPort = SubscriptionService['port']
