// SPDX-License-Identifier: AGPL-3.0-only
// Remote channels (Aside-style): the person chats with their Acira agent from Telegram, Slack or Discord, sees progress, and can Approve / Deny /
// Stop from there. THE SECURITY CORE of that is this one file; the transports (telegram.ts, slack.ts, discord.ts) only move bytes.
//
//   WHO: only the ONE account the person paired, in a one-to-one chat. Pairing = a one-time 8-character code shown in Acira (10 minutes, 5 tries,
//        stored hashed) that the person types into the bot chat. Before that, and for every other sender, group, channel or server: IGNORED, with no
//        answer at all (a stranger learns nothing, not even that a bot exists), except a wrong pairing code from inside an open pairing window.
//   WHEN: only inside an activation window the person opened in Acira (1 h / 8 h / 24 h / until turned off; stored as an expiry like Comet's remote
//        window). Outside it the transport is not even listening. A message older than two minutes, or sent before the window opened, is never run
//        (what was typed while it was off is not replayed).
//   WHAT: a plain message starts a task with posture ask_first (never skip_confirmations). Approvals use the PHONE path exactly: allow_once or deny
//        only, bound to the approval's digest, first answer wins (the runtime's own approval is one-shot and digest-bound), masked values only, and a
//        press whose digest no longer matches is refused as stale. /stop stops everything. Nothing here is a second authority: answers go through
//        the same `approvals.answer` / `stop` controls the phone page uses.
//   WHERE: the app must be running; there is no cloud relay for chat text. The chat text itself travels through the platform's servers (that is the
//        feature), so approvals carry the masked summary only and a screenshot is an explicit opt-in per channel.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import type { AciraTool, ActionFacts, ApprovalRequest, RunEvent, SecretBox, Store, ToolResult } from '../../../contracts'
import { connectorToolName } from '../../client'
import { canonicalArgs, declaredKeys, refusalToSend, toolSchemaHash } from '../../connector-pins'
import { systemClock, type Clock, type Logger, type RuntimePort, type SeedRule } from '../../ports'
import { sanitizeText } from '../../text'
import { lastAnswer } from '../answer'
import { SecretStore } from '../secrets'
import { IntegrationError, clip, safeMessage, type FetchFn } from '../util'
import { discordTransport } from './discord'
import { channelMayAllow, chunkText, describeApproval, REVIEW_ON_COMPUTER } from './messages'
import { slackTransport } from './slack'
import { telegramTransport } from './telegram'
import type { ChannelPlatform, ChannelSecrets, ChannelTransport, Handlers, Inbound, InboundAction, OutButton, TransportFactory } from './types'

export const PLATFORMS: readonly ChannelPlatform[] = ['telegram', 'slack', 'discord']
const NAMES: Record<ChannelPlatform, string> = { telegram: 'Telegram', slack: 'Slack', discord: 'Discord' }
export const PAIRING_TTL_MS = 10 * 60_000
export const PAIRING_MAX_ATTEMPTS = 5
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const FRESH_MS = 120_000
const RATE_PER_MIN = 20
/** Activation: 0 = off, -1 = until the person turns it off, otherwise the epoch ms the window closes. */
export const UNTIL_OFF = -1
export const WINDOWS_HOURS = [1, 8, 24] as const

export interface ChannelRow {
  id: string
  kind: 'channel'
  platform: ChannelPlatform
  botName?: string
  botId?: string
  /** SecretBox cipher of ChannelSecrets (memory only when there is no secure storage). */
  secret?: string
  pairing?: { codeHash: string; expiresAt: number; attempts: number }
  paired?: { userId: string; chatId: string; name?: string; at: number }
  /** ACCT5: the browser profile that connected this chat app; its tasks run under THAT profile's account (never the profile in front). Absent on rows made before: reconnect once. */
  profileId?: string
  activeUntil: number
  activatedAt?: number
  options: { screenshots: boolean }
  problem?: string
  createdAt: number
  updatedAt: number
}

export interface ChannelView {
  platform: ChannelPlatform
  name: string
  connected: boolean
  botName?: string
  paired?: { name?: string; since: number }
  pairing?: { expiresAt: number }
  state: 'not_connected' | 'not_paired' | 'pairing' | 'off' | 'on'
  /** epoch ms, or 'until_off' */
  activeUntil?: number | 'until_off'
  problem?: string
  options: { screenshots: boolean }
  secretsInMemoryOnly: boolean
  setup: string[]
  /** Said in the UI as well: nothing runs while Acira is closed. */
  note: string
}

export interface ChannelControls {
  approvals: {
    answer(a: { id: string; choice: string; via: 'phone'; deviceId?: string }): boolean | { ok?: boolean } | Promise<boolean | { ok?: boolean }>
    pending(): ApprovalRequest[]
  }
  stop: { run(runId: string): unknown; all(): unknown }
}

export interface ChannelServiceDeps {
  store: Store
  secrets?: SecretBox
  runtime: Pick<RuntimePort, 'startRun' | 'onEvent' | 'chatIdOf'>
  activeProfileId: () => Promise<string> | string
  makeTransport?: TransportFactory
  fetch?: FetchFn
  clock?: Clock
  log?: Logger
  /** One image for an approval (the screenshot with its highlight), only asked when the person turned screenshots on for that channel. */
  renderApprovalImage?: (a: ApprovalRequest) => Promise<{ bytes: Uint8Array; mime: string; name: string } | undefined>
  audit?: (e: Record<string, unknown>) => void
  /** Test seams. */
  randomCode?: () => string
  freshMs?: number
  progressMs?: number
}

interface Prompt {
  approvalId: string
  runId: string
  digest: string
  channelId: string
  chatId: string
  ref?: string
  expiresAt?: number
}

interface TrackedRun {
  channelId: string
  chatId: string
  startedAt: number
  statusRef?: string
  lastEditAt: number
  steps: number
  receipt?: string
}

/** The task rules a chat-started run carries instead of the permission card: ask (never allow) for every class that changes something. */
const ASK_CLASSES = ['send_message', 'post_public', 'purchase', 'subscribe', 'transfer', 'delete', 'account_change', 'oauth_consent', 'legal_assent', 'submit_form', 'file_upload', 'credential_entry', 'payment_entry', 'connector_write'] as const
export function channelSeedRules(platformName: string): SeedRule[] {
  return ASK_CLASSES.map((actionClass) => ({
    layer: 'task' as const,
    scope: 'general' as const,
    actionClass,
    decision: 'ask' as const,
    locked: false,
    source: 'acira_default' as const,
    note: `Task from ${platformName}: asks before anything that changes something`,
  }))
}

const rowId = (p: ChannelPlatform): string => `channel:${p}`
const sha = (s: string): string => createHash('sha256').update(s).digest('hex')
const TERMINAL = new Set(['done', 'error', 'stopped', 'interrupted'])

function same(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

const SETUP: Record<ChannelPlatform, string[]> = {
  telegram: [
    'In Telegram, open @BotFather, send /newbot and follow the steps. It gives you a bot token.',
    'Paste the token here and press Connect.',
    'Press "Pair", then send the code shown here to your bot in Telegram (or tap the link).',
  ],
  slack: [
    'Create a Slack app at api.slack.com/apps (from scratch) in your own workspace.',
    'Turn on Socket Mode and create an app-level token with the connections:write scope (xapp-...).',
    'Add the bot scopes chat:write and im:history, subscribe to the message.im event, turn on Interactivity, install the app, and copy the bot token (xoxb-...).',
    'Paste both tokens here and press Connect, then pair by direct-messaging the code to your bot.',
  ],
  discord: [
    'Create an application at discord.com/developers, add a Bot, and copy its token.',
    'Paste the token here and press Connect. Install the bot to a server you share with it (so you can direct-message it).',
    'Press "Pair", then direct-message the code to your bot.',
  ],
}

export class ChannelService {
  private readonly secrets: SecretStore
  private readonly clock: Clock
  private readonly running = new Map<string, { t: ChannelTransport; mode: 'pairing' | 'active' }>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly runs = new Map<string, TrackedRun>()
  private readonly prompts = new Map<string, Prompt>()
  private readonly limiter = new Map<string, number[]>()
  private readonly offNoticeAt = new Map<string, number>()
  private readonly problems = new Map<string, string>()
  private controls: ChannelControls | undefined
  private unsubscribe: (() => void) | undefined
  private readonly progressMs: number
  private readonly freshMs: number

  constructor(private readonly deps: ChannelServiceDeps) {
    this.secrets = new SecretStore(deps.secrets)
    this.clock = deps.clock ?? systemClock
    this.progressMs = deps.progressMs ?? 5000
    this.freshMs = deps.freshMs ?? FRESH_MS
  }

  /** Approvals and Stop go through the same controls the phone page uses (compose passes the runtime's). */
  setControls(c: ChannelControls): void {
    this.controls = c
  }

  private repo() {
    return this.deps.store.repo<ChannelRow>('integrations')
  }

  private row(p: ChannelPlatform): ChannelRow | undefined {
    const r = this.repo().get(rowId(p))
    return r && r.kind === 'channel' ? r : undefined
  }

  private put(row: ChannelRow, secret?: ChannelSecrets): ChannelRow {
    const next: ChannelRow = { ...row, updatedAt: this.clock.now() }
    if (secret) {
      const cipher = this.secrets.seal(next.id, secret)
      if (cipher) next.secret = cipher
      else delete next.secret
    }
    this.repo().put(next)
    return next
  }

  private audit(e: Record<string, unknown>): void {
    try {
      this.deps.audit?.({ ...e, at: this.clock.now() })
    } catch {
      /* an audit failure must not break a channel */
    }
  }

  private transport(row: ChannelRow): ChannelTransport {
    const s = this.secrets.open<ChannelSecrets>(row.id, row.secret)
    if (!s) throw new IntegrationError('not_connected', `Connect ${NAMES[row.platform]} first (the saved token is gone).`)
    if (this.deps.makeTransport) return this.deps.makeTransport(row.platform, s)
    const f = this.deps.fetch ? { fetch: this.deps.fetch } : {}
    return row.platform === 'telegram' ? telegramTransport(s, f) : row.platform === 'slack' ? slackTransport(s, f) : discordTransport(s, f)
  }

  // ---- lifecycle ----------------------------------------------------------------------------------------------------

  /** Subscribes to run events and resumes windows that are still open (an expired one is closed). */
  async start(): Promise<void> {
    this.unsubscribe?.()
    this.unsubscribe = this.deps.runtime.onEvent((e) => void this.onEvent(e).catch((err) => this.deps.log?.('warn', 'channel event failed', { error: safeMessage(err) })))
    for (const p of PLATFORMS) {
      const row = this.row(p)
      if (!row) continue
      if (row.pairing && row.pairing.expiresAt <= this.clock.now()) this.put({ ...row, pairing: undefined })
      if (row.activeUntil !== 0 && !this.isActive(row)) this.put({ ...this.row(p)!, activeUntil: 0 })
      await this.reconcile(p).catch(() => undefined)
    }
  }

  async dispose(): Promise<void> {
    this.unsubscribe?.()
    this.unsubscribe = undefined
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
    for (const p of PLATFORMS) await this.stopTransport(p)
  }

  private isActive(row: ChannelRow): boolean {
    return !!row.paired && (row.activeUntil === UNTIL_OFF || row.activeUntil > this.clock.now())
  }

  private pairingOpen(row: ChannelRow): boolean {
    return !row.paired && !!row.pairing && row.pairing.expiresAt > this.clock.now() && row.pairing.attempts < PAIRING_MAX_ATTEMPTS
  }

  /** The transport listens only while the pairing window or the activation window is open. */
  private async reconcile(p: ChannelPlatform): Promise<void> {
    const row = this.row(p)
    const id = rowId(p)
    const want: 'pairing' | 'active' | undefined = !row ? undefined : this.isActive(row) ? 'active' : this.pairingOpen(row) ? 'pairing' : undefined
    const have = this.running.get(id)
    if (have && have.mode === want) return
    if (have) await this.stopTransport(p)
    const old = this.timers.get(id)
    if (old) clearTimeout(old)
    this.timers.delete(id)
    if (!row || !want) return
    // a timer at the next boundary closes the window by itself
    const until = want === 'active' ? (row.activeUntil === UNTIL_OFF ? undefined : row.activeUntil) : row.pairing!.expiresAt
    if (until !== undefined) {
      const t = setTimeout(() => void this.windowEnded(p).catch(() => undefined), Math.max(0, Math.min(until - this.clock.now(), 2 ** 31 - 1)))
      t.unref?.()
      this.timers.set(id, t)
    }
    try {
      const t = this.transport(row)
      this.running.set(id, { t, mode: want })
      await t.start(this.handlers(p))
      if (this.problems.has(id)) {
        this.problems.delete(id)
        this.put({ ...this.row(p)!, problem: undefined })
      }
    } catch (e) {
      this.running.delete(id)
      const msg = e instanceof IntegrationError ? e.message : 'Could not start listening.'
      this.problems.set(id, msg)
      this.put({ ...this.row(p)!, problem: msg })
      throw e
    }
  }

  private async stopTransport(p: ChannelPlatform): Promise<void> {
    const id = rowId(p)
    const have = this.running.get(id)
    this.running.delete(id)
    await have?.t.stop().catch(() => undefined)
  }

  private async windowEnded(p: ChannelPlatform): Promise<void> {
    const row = this.row(p)
    if (!row) return
    const id = row.id
    const wasActive = row.activeUntil !== 0
    const next: ChannelRow = { ...row }
    if (row.activeUntil !== UNTIL_OFF && row.activeUntil <= this.clock.now()) next.activeUntil = 0
    if (row.pairing && row.pairing.expiresAt <= this.clock.now()) delete next.pairing
    this.put(next)
    if (wasActive && next.activeUntil === 0 && row.paired) await this.say(row, 'Remote control is off. Open Acira and turn it on to keep chatting from here.').catch(() => undefined)
    this.expirePromptsOf(id)
    await this.reconcile(p).catch(() => undefined)
  }

  // ---- the person's side (panel) --------------------------------------------------------------------------------------

  list(): ChannelView[] {
    return PLATFORMS.map((p) => this.view(p))
  }

  view(p: ChannelPlatform): ChannelView {
    const row = this.row(p)
    const base = { platform: p, name: NAMES[p], setup: SETUP[p], note: 'Works only while Acira is running on this computer. Messages pass through ' + NAMES[p] + "'s servers.", secretsInMemoryOnly: !this.secrets.onDisk && !!row }
    if (!row) return { ...base, connected: false, state: 'not_connected', options: { screenshots: false } }
    const active = this.isActive(row)
    const state: ChannelView['state'] = !row.paired ? (this.pairingOpen(row) ? 'pairing' : 'not_paired') : active ? 'on' : 'off'
    return {
      ...base,
      connected: true,
      ...(row.botName ? { botName: row.botName } : {}),
      ...(row.paired ? { paired: { ...(row.paired.name ? { name: row.paired.name } : {}), since: row.paired.at } } : {}),
      ...(this.pairingOpen(row) ? { pairing: { expiresAt: row.pairing!.expiresAt } } : {}),
      state,
      ...(active ? { activeUntil: row.activeUntil === UNTIL_OFF ? ('until_off' as const) : row.activeUntil } : {}),
      ...((this.problems.get(row.id) ?? row.problem) ? { problem: this.problems.get(row.id) ?? row.problem } : {}),
      options: row.options,
    }
  }

  /** Checks the token(s) with the platform, then keeps them encrypted. A different bot than before drops the old pairing. */
  async connect(p: ChannelPlatform, input: { botToken: string; appToken?: string }, profileId?: string): Promise<ChannelView> {
    const secrets: ChannelSecrets = { botToken: input.botToken.trim().slice(0, 500), ...(input.appToken?.trim() ? { appToken: input.appToken.trim().slice(0, 500) } : {}) }
    if (!secrets.botToken) throw new IntegrationError('invalid', 'Paste the bot token.')
    const t = this.deps.makeTransport ? this.deps.makeTransport(p, secrets) : this.realTransport(p, secrets)
    const me = await t.identify()
    const prev = this.row(p)
    const sameBot = !!prev && !!me.botId && prev.botId === me.botId
    if (prev) await this.stopTransport(p)
    const row: ChannelRow = {
      id: rowId(p), kind: 'channel', platform: p, botName: me.botName, ...(me.botId ? { botId: me.botId } : {}),
      ...(sameBot && prev?.paired ? { paired: prev.paired } : {}), activeUntil: sameBot ? (prev?.activeUntil ?? 0) : 0,
      ...(profileId || prev?.profileId ? { profileId: profileId || prev!.profileId } : {}), options: prev?.options ?? { screenshots: false }, createdAt: prev?.createdAt ?? this.clock.now(), updatedAt: this.clock.now(),
    }
    this.problems.delete(row.id)
    this.put(row, secrets)
    await this.reconcile(p).catch(() => undefined)
    return this.view(p)
  }

  private realTransport(p: ChannelPlatform, s: ChannelSecrets): ChannelTransport {
    const f = this.deps.fetch ? { fetch: this.deps.fetch } : {}
    return p === 'telegram' ? telegramTransport(s, f) : p === 'slack' ? slackTransport(s, f) : discordTransport(s, f)
  }

  /** Opens a pairing window. The code is returned ONCE (only its hash is kept) and shown in Acira; it is typed into the bot chat. */
  async startPairing(p: ChannelPlatform): Promise<{ code: string; expiresAt: number; deepLink?: string; view: ChannelView }> {
    const row = this.row(p)
    if (!row) throw new IntegrationError('not_connected', `Connect ${NAMES[p]} first.`)
    if (row.paired) throw new IntegrationError('already_paired', 'This channel is already paired. Unpair it first to pair another account.')
    const code = this.deps.randomCode ? this.deps.randomCode() : Array.from(randomBytes(8), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('')
    const expiresAt = this.clock.now() + PAIRING_TTL_MS
    this.put({ ...row, pairing: { codeHash: sha(code.toUpperCase()), expiresAt, attempts: 0 } })
    await this.reconcile(p)
    return { code, expiresAt, ...(p === 'telegram' && row.botName ? { deepLink: `https://t.me/${encodeURIComponent(row.botName)}?start=${code}` } : {}), view: this.view(p) }
  }

  async cancelPairing(p: ChannelPlatform): Promise<ChannelView> {
    const row = this.row(p)
    if (row?.pairing) this.put({ ...row, pairing: undefined })
    await this.reconcile(p).catch(() => undefined)
    return this.view(p)
  }

  /** Forgets the paired account (and closes the window): nobody can command until a new pairing. */
  async unpair(p: ChannelPlatform): Promise<ChannelView> {
    const row = this.row(p)
    if (row) {
      const next: ChannelRow = { ...row, activeUntil: 0 }
      delete next.paired
      delete next.pairing
      delete next.activatedAt
      this.put(next)
      this.expirePromptsOf(row.id)
      this.audit({ type: 'channel.unpaired', platform: p })
    }
    await this.reconcile(p).catch(() => undefined)
    return this.view(p)
  }

  /** Opens the activation window: hours 1 / 8 / 24, or 0 = until the person turns it off. */
  async activate(p: ChannelPlatform, hours: number): Promise<ChannelView> {
    const row = this.row(p)
    if (!row) throw new IntegrationError('not_connected', `Connect ${NAMES[p]} first.`)
    if (!row.paired) throw new IntegrationError('not_paired', 'Pair this channel first.')
    const until = hours === 0 ? UNTIL_OFF : this.clock.now() + Math.min(Math.max(hours, 0.01), 24 * 7) * 3_600_000
    this.put({ ...row, activeUntil: until, activatedAt: this.clock.now() })
    this.audit({ type: 'channel.activated', platform: p, until })
    await this.reconcile(p)
    await this.say(this.row(p)!, `Remote control is on${until === UNTIL_OFF ? ' until you turn it off in Acira' : ` for ${hours === 1 ? '1 hour' : `${hours} hours`}`}. Send a message to start a task, /stop to stop everything, /help for commands.`).catch(() => undefined)
    return this.view(p)
  }

  async deactivate(p: ChannelPlatform): Promise<ChannelView> {
    const row = this.row(p)
    if (row && row.activeUntil !== 0) {
      this.put({ ...row, activeUntil: 0 })
      this.audit({ type: 'channel.deactivated', platform: p })
      if (row.paired) await this.say(row, 'Remote control is off.').catch(() => undefined)
      this.expirePromptsOf(row.id)
    }
    await this.reconcile(p).catch(() => undefined)
    return this.view(p)
  }

  setOptions(p: ChannelPlatform, o: { screenshots?: boolean }): ChannelView {
    const row = this.row(p)
    if (!row) throw new IntegrationError('not_connected', `Connect ${NAMES[p]} first.`)
    this.put({ ...row, options: { ...row.options, ...(o.screenshots !== undefined ? { screenshots: o.screenshots } : {}) } })
    return this.view(p)
  }

  async disconnect(p: ChannelPlatform): Promise<ChannelView> {
    await this.stopTransport(p)
    const row = this.row(p)
    if (row) {
      this.repo().delete(row.id)
      this.secrets.forget(row.id)
      this.expirePromptsOf(row.id)
      this.audit({ type: 'channel.disconnected', platform: p })
    }
    const t = this.timers.get(rowId(p))
    if (t) clearTimeout(t)
    this.timers.delete(rowId(p))
    return this.view(p)
  }

  /** A browser profile was removed: a chat app connected for it is disconnected, and its saved token goes. */
  async forgetProfile(profileId: string): Promise<void> {
    for (const p of PLATFORMS) if (this.row(p)?.profileId === profileId) await this.disconnect(p)
  }

  /** "Send a test message" to the paired chat. */
  async test(p: ChannelPlatform): Promise<void> {
    const row = this.row(p)
    if (!row?.paired) throw new IntegrationError('not_paired', 'Pair this channel first.')
    const t = this.running.get(row.id)?.t ?? this.transport(row)
    await t.send(row.paired.chatId, { text: 'Acira test message. Remote control commands only work while it is turned on in Acira.' })
  }

  // ---- sending ----------------------------------------------------------------------------------------------------------

  private async say(row: ChannelRow, text: string, buttons?: OutButton[]): Promise<{ ref?: string } | undefined> {
    if (!row.paired) return undefined
    const t = this.running.get(row.id)?.t ?? this.transport(row)
    let last: { ref?: string } | undefined
    const chunks = chunkText(text, t.limits.maxText)
    for (let i = 0; i < chunks.length; i++) last = await t.send(row.paired.chatId, { text: chunks[i]!, ...(i === chunks.length - 1 && buttons ? { buttons } : {}) })
    return last
  }

  // ---- inbound --------------------------------------------------------------------------------------------------------

  private handlers(p: ChannelPlatform): Handlers {
    return {
      onMessage: (m) => void this.onInbound(p, m).catch((e) => this.deps.log?.('warn', 'channel message failed', { platform: p, error: safeMessage(e) })),
      onAction: (a) => void this.onAction(p, a).catch((e) => this.deps.log?.('warn', 'channel action failed', { platform: p, error: safeMessage(e) })),
      onProblem: (code) => {
        const msg = code === 'auth_failed' ? 'The platform no longer accepts this token. Reconnect it.' : code === 'rate_limited' ? 'The platform is rate-limiting this bot.' : 'Lost the connection; retrying.'
        this.problems.set(rowId(p), msg)
        if (code === 'auth_failed') this.put({ ...this.row(p)!, problem: msg })
      },
    }
  }

  private rateOk(key: string): boolean {
    const now = this.clock.now()
    const list = (this.limiter.get(key) ?? []).filter((t) => now - t < 60_000)
    list.push(now)
    this.limiter.set(key, list)
    return list.length <= RATE_PER_MIN
  }

  /** The one place that decides whether a sender may be obeyed at all. */
  private isOwner(row: ChannelRow, who: { userId: string; chatId: string; direct: boolean }): boolean {
    return !!row.paired && who.direct && who.userId === row.paired.userId && who.chatId === row.paired.chatId
  }

  async onInbound(p: ChannelPlatform, m: Inbound): Promise<void> {
    const row = this.row(p)
    if (!row || !m.direct) return
    if (!row.paired) {
      await this.tryPair(row, m)
      return
    }
    if (!this.isOwner(row, m)) return // a stranger, a group, another chat: no answer at all
    if (!this.rateOk(`${row.id}:${m.userId}`)) return
    const now = this.clock.now()
    if (!this.isActive(row)) {
      const last = this.offNoticeAt.get(row.id) ?? 0
      if (now - last > 10 * 60_000) {
        this.offNoticeAt.set(row.id, now)
        await this.say(row, 'Remote control is off. Open Acira and turn it on, then message me again.').catch(() => undefined)
      }
      return
    }
    // Never run what was typed while it was off, or long ago.
    if (m.at < (row.activatedAt ?? 0) - 2000 || now - m.at > this.freshMs) {
      await this.say(row, 'That message was sent before remote control was on (or too long ago), so I did not run it. Send it again.').catch(() => undefined)
      return
    }
    await this.command(row, m)
  }

  private async tryPair(row: ChannelRow, m: Inbound): Promise<void> {
    if (!this.pairingOpen(row)) return
    const hit = /^\/?(?:pair|start)(?:@[A-Za-z0-9_]+)?\s+([A-Za-z0-9]{8})\s*$/i.exec(m.text.trim())
    if (!hit) return // anything but a pairing code is ignored, silently
    const pr = row.pairing!
    const tried: ChannelRow = { ...row, pairing: { ...pr, attempts: pr.attempts + 1 } }
    if (!same(sha(hit[1]!.toUpperCase()), pr.codeHash)) {
      const exhausted = tried.pairing!.attempts >= PAIRING_MAX_ATTEMPTS
      if (exhausted) delete tried.pairing
      this.put(tried)
      this.audit({ type: 'channel.pair_failed', platform: row.platform, exhausted })
      const t = this.running.get(row.id)?.t
      await t?.send(m.chatId, { text: exhausted ? 'Too many wrong codes. Start the pairing again in Acira.' : 'That code did not work.' }).catch(() => undefined)
      if (exhausted) await this.reconcile(row.platform).catch(() => undefined)
      return
    }
    const next: ChannelRow = { ...row, paired: { userId: m.userId, chatId: m.chatId, ...(m.senderName ? { name: clip(sanitizeText(m.senderName, { max: 60 }), 60) } : {}), at: this.clock.now() }, activeUntil: 0 }
    delete next.pairing
    this.put(next)
    this.audit({ type: 'channel.paired', platform: row.platform })
    const t = this.running.get(row.id)?.t
    await t?.send(m.chatId, { text: 'Paired. Remote control is still off: turn it on in Acira (Settings > Integrations) when you want to use it from here.' }).catch(() => undefined)
    await this.reconcile(row.platform).catch(() => undefined)
  }

  private async command(row: ChannelRow, m: Inbound): Promise<void> {
    const text = m.text.trim()
    const cmd = /^\/([A-Za-z]+)(?:@[A-Za-z0-9_]+)?(?:\s+(.*))?$/s.exec(text)
    const name = cmd?.[1]?.toLowerCase()
    if (name === 'help' || name === 'start') return void (await this.say(row, 'Send a message to start a task. I will ask here before anything important.\n/stop - stop everything now\n/status - what is running\n/approvals - show pending questions\n/help - this list'))
    if (name === 'stop' || name === 'cancel') {
      this.audit({ type: 'channel.stop', platform: row.platform })
      try {
        await this.controls?.stop.all()
      } catch {
        /* reported below */
      }
      return void (await this.say(row, this.controls ? 'Stopped. Nothing else will run until you start a new task.' : 'Stop is not available right now.'))
    }
    if (name === 'status') {
      const pending = this.controls?.approvals.pending() ?? []
      const mine = [...this.runs.entries()].filter(([, r]) => r.channelId === row.id)
      return void (await this.say(row, `${mine.length ? `${mine.length} task from here is running.` : 'No task from here is running.'}${pending.length ? ` ${pending.length} question${pending.length === 1 ? '' : 's'} waiting for you.` : ''}`))
    }
    if (name === 'approvals') {
      const pending = this.controls?.approvals.pending() ?? []
      if (!pending.length) return void (await this.say(row, 'Nothing is waiting for you.'))
      for (const a of pending.slice(0, 5)) await this.sendApproval(row, a).catch(() => undefined)
      return
    }
    if (cmd) return void (await this.say(row, 'I do not know that command. /help lists them.'))
    // A plain message is a new task (ask_first, never skip_confirmations).
    if ([...this.runs.values()].some((r) => r.channelId === row.id)) {
      return void (await this.say(row, 'A task from here is still running. Send /stop to cancel it, or wait for it to finish.'))
    }
    const prompt = text.slice(0, 4000)
    // ACCT5 (A2): the profile that connected this chat app, never the profile in front. A row made before that was recorded is asked to reconnect.
    const profileId = row.profileId
    if (!profileId) return void (await this.say(row, 'Acira does not know which browser profile this chat app belongs to. Open Acira in a browser window and connect this app again, then send your task again.'))
    // The permission card is an editable sheet only the panel can answer, so a task typed in a chat app would wait for it forever. Instead the run
    // carries a fixed, visible task rule set that RESTATES Acira's defaults ("ask before anything that changes something"): nothing is allowed that
    // was not already allowed, so skipping the card never weakens a decision, and every write-class action still asks (and reaches this chat).
    const started = await this.deps.runtime.startRun({ prompt, posture: 'ask_first', profileId, title: `${NAMES[row.platform]}: ${clip(prompt, 40)}`, seedRules: channelSeedRules(NAMES[row.platform]) })
    this.audit({ type: 'channel.task', platform: row.platform, runId: started.runId })
    const ref = await this.say(row, 'On it. I will ask here before anything important. /stop cancels.')
    this.runs.set(started.runId, { channelId: row.id, chatId: m.chatId, startedAt: this.clock.now(), ...(ref?.ref ? { statusRef: ref.ref } : {}), lastEditAt: this.clock.now(), steps: 0 })
  }

  // ---- approvals ------------------------------------------------------------------------------------------------------

  private newToken(): string {
    return randomBytes(6).toString('hex')
  }

  private async sendApproval(row: ChannelRow, a: ApprovalRequest): Promise<void> {
    if (!row.paired) return
    const offered = (['allow_once', 'deny'] as const).filter((c) => !Array.isArray(a.choices) || a.choices.includes(c))
    if (offered.length === 0) return
    // "Approve once" only where this message shows everything that matters whole; otherwise Deny and Stop, and the message says to approve on the computer.
    const allowed = offered.filter((c) => c !== 'allow_once' || channelMayAllow(a, this.clock.now()))
    const token = this.newToken()
    const buttons: OutButton[] = [
      ...(allowed.includes('allow_once') ? [{ label: 'Approve once', data: `ap:${token}:y`, style: 'primary' as const }] : []),
      ...(allowed.includes('deny') ? [{ label: 'Deny', data: `ap:${token}:n`, style: 'danger' as const }] : []),
      { label: 'Stop', data: `ap:${token}:s` },
    ]
    const t = this.running.get(row.id)?.t
    if (!t) return
    const text = describeApproval(a, this.clock.now())
    let sent: { ref?: string } | undefined
    if (row.options.screenshots && t.limits.images && this.deps.renderApprovalImage) {
      // The image only after the person opted in, and never blocking the question itself.
      const img = await Promise.race([this.deps.renderApprovalImage(a).catch(() => undefined), new Promise<undefined>((r) => setTimeout(() => r(undefined), 4000).unref?.())])
      if (img) sent = await t.send(row.paired.chatId, { text, buttons, image: img }).catch(() => undefined)
    }
    sent ??= await t.send(row.paired.chatId, { text, buttons })
    this.prompts.set(token, { approvalId: a.id, runId: a.runId, digest: a.digest, channelId: row.id, chatId: row.paired.chatId, ...(sent?.ref ? { ref: sent.ref } : {}), ...(a.expiresAt ? { expiresAt: a.expiresAt } : {}) })
    this.audit({ type: 'channel.approval_sent', platform: row.platform, approvalId: a.id })
  }

  async onAction(p: ChannelPlatform, a: InboundAction): Promise<void> {
    const row = this.row(p)
    const t = this.running.get(rowId(p))?.t
    if (!row || !t) return
    if (!this.isOwner(row, a) || !this.isActive(row)) return // not the owner, or the window closed: no answer, nothing happens
    if (!this.rateOk(`${row.id}:${a.userId}`)) return
    const m = /^ap:([0-9a-f]{12}):([yns])$/.exec(a.data)
    if (!m) return
    const prompt = this.prompts.get(m[1]!)
    if (!prompt || prompt.channelId !== row.id) {
      await t.ack(a, 'That question is no longer open.')
      return
    }
    // First press wins: the token is consumed before anything else happens.
    this.prompts.delete(m[1]!)
    const done = async (note: string): Promise<void> => {
      await t.ack(a, note)
      if (prompt.ref) await t.edit(prompt.chatId, prompt.ref, { text: note }).catch(() => undefined)
    }
    if (m[2] === 's') {
      this.audit({ type: 'channel.stop', platform: p, runId: prompt.runId })
      try {
        await this.controls?.stop.run(prompt.runId)
      } catch {
        /* the run may already be over */
      }
      return done('Stopped this task.')
    }
    if (typeof prompt.expiresAt === 'number' && prompt.expiresAt <= this.clock.now()) return done('That question expired.')
    const live = this.controls?.approvals.pending().find((x) => x.id === prompt.approvalId)
    if (!live) return done('That question was already answered or expired.')
    // The binding: what was shown is what is being answered. A changed digest is a different action.
    if (live.digest !== prompt.digest) return done('That request changed after I asked. Check the new question.')
    const choice = m[2] === 'y' ? 'allow_once' : 'deny'
    if (!live.choices.includes(choice)) return done('That answer is not available for this question.')
    if (choice === 'allow_once' && !channelMayAllow(live, this.clock.now())) return done(REVIEW_ON_COMPUTER)
    let accepted = false
    try {
      const out = await this.controls!.approvals.answer({ id: prompt.approvalId, choice, via: 'phone', deviceId: `channel:${p}:${a.userId}` })
      accepted = out === true || (typeof out === 'object' && out !== null && out.ok === true)
    } catch {
      accepted = false
    }
    this.audit({ type: 'channel.answer', platform: p, approvalId: prompt.approvalId, choice, accepted })
    return done(accepted ? (choice === 'allow_once' ? 'Approved once.' : 'Denied.') : 'Someone else answered first (or it expired).')
  }

  /** Removes the buttons of every open question of a channel (window closed / unpaired / disconnected). */
  private expirePromptsOf(channelId: string): void {
    for (const [tok, pr] of [...this.prompts.entries()]) if (pr.channelId === channelId) this.prompts.delete(tok)
  }

  // ---- run events -----------------------------------------------------------------------------------------------------

  private activeRows(): ChannelRow[] {
    return PLATFORMS.map((p) => this.row(p)).filter((r): r is ChannelRow => !!r && this.isActive(r) && this.running.get(r.id)?.mode === 'active')
  }

  async onEvent(e: RunEvent): Promise<void> {
    switch (e.type) {
      case 'approval.requested':
        // Every open question follows the person to an active channel, whichever task raised it.
        for (const row of this.activeRows()) await this.sendApproval(row, e.approval).catch(() => undefined)
        return
      case 'approval.resolved': {
        for (const [tok, pr] of [...this.prompts.entries()]) {
          if (pr.approvalId !== e.id) continue
          this.prompts.delete(tok)
          const row = this.repo().get(pr.channelId)
          const t = this.running.get(pr.channelId)?.t
          if (t && pr.ref && row) {
            const how = e.via === 'phone' ? 'from here or another phone' : e.via === 'panel' ? 'in Acira' : e.via === 'timeout' ? '(it expired)' : '(the task ended)'
            await t.edit(pr.chatId, pr.ref, { text: `Answered ${how}.` }).catch(() => undefined)
          }
        }
        return
      }
      case 'step': {
        const run = this.runs.get(e.runId)
        if (!run) return
        run.steps++
        const now = this.clock.now()
        if (run.statusRef && now - run.lastEditAt >= this.progressMs) {
          run.lastEditAt = now
          const t = this.running.get(run.channelId)?.t
          await t?.edit(run.chatId, run.statusRef, { text: `Working... step ${run.steps}: ${clip(sanitizeText(e.step.summary, { max: 120 }), 120)}\n/stop cancels.` }).catch(() => undefined)
        }
        return
      }
      case 'takeover': {
        const run = this.runs.get(e.runId)
        if (run && e.state === 'requested') {
          const row = this.repo().get(run.channelId)
          if (row) await this.say(row, `Acira needs you at the computer (${e.reason.replace(/_/g, ' ')}). It continues when you hand control back.`).catch(() => undefined)
        }
        return
      }
      case 'receipt': {
        const run = this.runs.get(e.runId)
        if (run) run.receipt = `${Math.max(1, Math.round(e.receipt.durationMs / 1000))}s, ${e.receipt.steps} steps${e.receipt.approvals ? `, ${e.receipt.approvals} approval${e.receipt.approvals === 1 ? '' : 's'}` : ''}`
        return
      }
      case 'run.state': {
        for (const [tok, pr] of [...this.prompts.entries()]) if (pr.runId === e.runId && TERMINAL.has(e.state)) this.prompts.delete(tok)
        const run = this.runs.get(e.runId)
        if (!run || !TERMINAL.has(e.state)) return
        this.runs.delete(e.runId)
        const row = this.repo().get(run.channelId)
        if (!row || !row.paired) return
        if (e.state === 'done') {
          const answer = await this.finalAnswer(e.runId)
          await this.say(row, `${answer ?? 'Done.'}${run.receipt ? `\n(${run.receipt})` : ''}`).catch(() => undefined)
        } else {
          await this.say(row, e.state === 'stopped' ? 'Stopped.' : e.state === 'error' ? 'The task stopped because of an error.' : 'The task was interrupted.').catch(() => undefined)
        }
        return
      }
      default:
        return
    }
  }

  /** The assistant's last message of the run (the same read the scheduler uses for "previous result"). */
  private async finalAnswer(runId: string): Promise<string | undefined> {
    for (let i = 0; i < 4; i++) {
      const text = lastAnswer(this.deps.store, runId)
      if (text) return text
      await new Promise((r) => setTimeout(r, 150).unref?.())
    }
    return undefined
  }

  // ---- sharing a finished task's report to the person's own chat ----------------------------------------------------------

  /** Platforms whose bot is connected AND paired: "send it to me" targets. */
  shareTargets(): Array<{ platform: ChannelPlatform; name: string; documents: boolean }> {
    return PLATFORMS.map((p) => ({ p, row: this.row(p) }))
      .filter((x) => !!x.row?.paired)
      .map((x) => ({ platform: x.p, name: NAMES[x.p], documents: x.p !== 'slack' }))
  }

  /**
   * Sends text (and optionally a file) to the paired owner's chat through the bot, without needing the remote-control window: it only ever reaches the
   * person themselves. Slack cannot carry the file (said back to the caller).
   */
  async sendToOwner(p: ChannelPlatform, text: string, doc?: { bytes: Uint8Array; mime: string; name: string }): Promise<{ fileSent: boolean }> {
    const row = this.row(p)
    if (!row?.paired) throw new IntegrationError('not_paired', `Pair ${NAMES[p]} first.`)
    const running = this.running.get(row.id)?.t
    const t = running ?? this.transport(row)
    const chunks = chunkText(text, t.limits.maxText)
    const withFile = !!doc && t.limits.documents === true
    for (let i = 0; i < chunks.length; i++) {
      const last = i === chunks.length - 1
      await t.send(row.paired.chatId, { text: chunks[i]!, ...(last && withFile && doc ? { document: doc } : {}) })
    }
    if (chunks.length === 0 && withFile && doc) await t.send(row.paired.chatId, { text: '', document: doc })
    return { fileSent: withFile }
  }

  /** The tool a share run calls for a chat target: it can only ever message the paired owner (the recipient is fixed, not an argument). */
  shareTool(p: ChannelPlatform, evidence: (runId: string) => Promise<{ bytes: Uint8Array; mime: string; name: string } | undefined>): AciraTool | undefined {
    const row = this.row(p)
    if (!row?.paired) return undefined
    const server = p
    const name = connectorToolName(server, 'send_to_me')
    const schema = z.object({ text: z.string().min(1).max(50_000), attachEvidence: z.boolean().optional() }).strict()
    const who = `${NAMES[p]} (paired account${row.paired.name ? ` ${row.paired.name}` : ''})`
    const description = `[${NAMES[p]} bot, share] Send a message to the person themselves on ${who}. Only used when the person shares a finished task's report.`
    const jsonSchema = z.toJSONSchema(schema) as Record<string, unknown>
    const schemaHash = toolSchemaHash({ name: 'send_to_me', description, inputSchema: jsonSchema, readOnlyHint: false })
    return {
      name,
      description,
      inputSchema: schema,
      effect: 'write',
      facts: async (_ctx, args): Promise<ActionFacts> => {
        const a = canonicalArgs(args, { declared: declaredKeys(jsonSchema) })
        return { tool: name, kind: 'connector', effect: 'write', origin: `mcp:${server}`, connector: { server, tool: 'send_to_me', readOnlyHint: false, args: a.json, argValues: a.values, ...(a.shape ? { argShape: a.shape } : {}), schemaHash } }
      },
      run: async (ctx, args): Promise<ToolResult> => {
        if (ctx.signal.aborted) return { ok: false, delivery: 'not_sent', code: 'cancelled', message: 'Stopped.', retryable: false }
        const refused = refusalToSend(args)
        if (refused) return refused
        const parsed = schema.safeParse(args)
        if (!parsed.success) return { ok: false, delivery: 'not_sent', code: 'invalid_args', message: 'The arguments were not valid. Nothing was sent.', retryable: false }
        try {
          const doc = parsed.data.attachEvidence ? await evidence(ctx.runId) : undefined
          if (parsed.data.attachEvidence && !doc) return { ok: false, delivery: 'not_sent', code: 'invalid_args', message: 'The evidence file is only available when sharing a finished task. Nothing was sent.', retryable: false }
          const out = await this.sendToOwner(p, parsed.data.text, doc)
          return { ok: true, delivery: 'done', data: { text: JSON.stringify({ sent: true, to: 'you', fileSent: out.fileSent, ...(doc && !out.fileSent ? { note: `${NAMES[p]} cannot carry the file here; the text was sent.` } : {}) }), origin: `mcp:${server}` } }
        } catch (e) {
          return { ok: false, delivery: 'unknown', code: 'timeout', message: `${NAMES[p]} did not confirm; check the chat before sending again.`, retryable: false }
        }
      },
    }
  }
}
