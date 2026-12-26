// SPDX-License-Identifier: AGPL-3.0-only
// The integrations hub: connector platforms (Klavis, Pipedream, Composio, Zapier, registry browse), Google / Microsoft accounts and remote channels,
// composed once and exposed through four IPC channels (contracts IPC_INVOKE: integrations.list / .platform / .account / .channel / .registry).
// Everything that grants authority (connect, disconnect, pair, turn a window on, trust reads) needs `ctx.senderIsPanel === true`; only `list` and the
// registry browse are open to any sender, and they return statuses and public metadata only, never a token, key or address.

import { z } from 'zod'
import type { AciraTool, ApprovalRequest, SecretBox, Store } from '../../contracts'
import { ConnectorError, type ConnectorManager, type ConnectorRow, type DynamicHeaders } from '../client'
import type { ConnectorTrustRules } from '../connector-rules'
import type { IpcContext, IpcReply } from '../ipc'
import type { Clock, Logger, RuntimePort } from '../ports'
import { platformHidden, registryBrowseShown } from '../../ours-only'
import { createBroker, dailyLimitMessage, type BrokerPort, type DailyLimit } from './broker'
import { ChannelService, type ChannelControls } from './channels/service'
import type { TransportFactory } from './channels/types'
import type { IntegrationsConfig } from './config'
import { PlatformManager, platformErrorOf } from './platforms/manager'
import { searchRegistry } from './platforms/registry'
import { IntegrationError, safeMessage, type FetchFn } from './util'
import { NudgeService } from './nudge'
import { ShareService } from './share'
import { WorkspaceManager } from './workspace/manager'
import type { Attachment } from './workspace/ops'
import { scopedProfile } from '../../cloud/registry' // ACCT5

export interface IntegrationsDeps {
  store: Store
  secrets?: SecretBox
  connectors: ConnectorManager
  registry?: { registerTool(tool: AciraTool, opts?: { replace?: boolean }): void; unregisterTool(name: string): void }
  trustRules?: ConnectorTrustRules
  runtime: Pick<RuntimePort, 'startRun' | 'startExternalRun' | 'onEvent' | 'chatIdOf' | 'emit'>
  activeProfileId: () => Promise<string> | string
  config: IntegrationsConfig
  /** Acira Cloud's connect-broker (managed platforms). Absent: managed mode is off and the panel says to paste a key. */
  broker?: BrokerPort
  openUrl?: (url: string) => void | Promise<void>
  fetch?: FetchFn
  clock?: Clock
  log?: Logger
  /** Test seams / shell hooks. */
  makeTransport?: TransportFactory
  renderApprovalImage?: (a: ApprovalRequest) => Promise<{ bytes: Uint8Array; mime: string; name: string } | undefined>
  audit?: (e: Record<string, unknown>) => void
  /** The evidence page (audit export) of a finished run, for "Send this to ..." with the evidence file. */
  evidence?: (runId: string) => Promise<Attachment | undefined>
  oauthUrls?: ConstructorParameters<typeof WorkspaceManager>[0]['oauthUrls']
  callbackPorts?: number[]
}

export interface Integrations {
  platforms: PlatformManager
  workspace: WorkspaceManager
  channels: ChannelService
  share: ShareService
  nudges: NudgeService
  /** Headers every request of a platform-made connector must carry fresh (hand to ConnectorManager `dynamicHeaders`). */
  dynamicHeaders(row: ConnectorRow): DynamicHeaders | undefined
  invoke(name: string, payload: unknown, ctx?: IpcContext): Promise<IpcReply | undefined>
  setControls(c: ChannelControls): void
  start(): Promise<void>
  dispose(): Promise<void>
}

export const INTEGRATIONS_IPC = ['integrations.list', 'integrations.platform', 'integrations.account', 'integrations.channel', 'integrations.registry', 'integrations.share'] as const

const fail = (code: string, message: string, extra?: Record<string, string | number | boolean>): IpcReply => ({ ...(extra ?? {}), ok: false, code, message })
const untrusted = (): IpcReply => fail('untrusted_sender', 'Only the Acira panel can do this.')
const invalid = (e: z.ZodError): IpcReply => fail('invalid_payload', e.issues[0] ? `${e.issues[0].path.join('.') || 'payload'}: ${e.issues[0].message}` : 'Invalid request.')

/** The panel's view of a used-up daily allowance: plain fields and the sentence to show. */
function limitView(l: DailyLimit | undefined): { plan: string; limit: number; retryAfterSec: number; message: string; upgrade: boolean } | undefined {
  return l ? { plan: l.plan, limit: l.limit, retryAfterSec: l.retryAfterSec, message: dailyLimitMessage(l), upgrade: l.plan === 'free' } : undefined
}

/** LAND23: the third-party gateway routes are closed. The manager code below stays only as dead weight until it is deleted; nothing reaches it. */
const ALLOW_GATEWAY_ROUTES = false as boolean
const platformId = z.enum(['klavis', 'pipedream', 'composio', 'zapier'])
const channelId = z.enum(['telegram', 'slack', 'discord'])
const provider = z.enum(['google', 'microsoft'])
const app = z.string().trim().min(1).max(130)

const platformSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('connect'), platform: platformId, mode: z.enum(['managed', 'own_key']), apiKey: z.string().max(600).optional(), clientId: z.string().max(300).optional(), clientSecret: z.string().max(600).optional(), projectId: z.string().max(100).optional(), environment: z.enum(['development', 'production']).optional() }).strict(),
  z.object({ action: z.literal('disconnect'), platform: platformId }).strict(),
  z.object({ action: z.literal('klavisApps'), apps: z.array(app).min(1).max(30) }).strict(),
  z.object({ action: z.literal('klavisStatus') }).strict(),
  z.object({ action: z.literal('klavisKey'), app, apiKey: z.string().min(1).max(4096) }).strict(),
  z.object({ action: z.literal('klavisRemove'), app }).strict(),
  z.object({ action: z.literal('openLink'), platform: platformId, app }).strict(),
  z.object({ action: z.literal('pipedreamApps'), q: z.string().max(80).optional(), after: z.string().max(200).optional() }).strict(),
  z.object({ action: z.literal('pipedreamConnect'), app }).strict(),
  z.object({ action: z.literal('pipedreamStatus'), app }).strict(),
  z.object({ action: z.literal('pipedreamRemove'), app }).strict(),
])

const accountSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('connect'), provider, services: z.array(z.string().max(40)).min(1).max(10), ownClient: z.object({ clientId: z.string().max(300), clientSecret: z.string().max(600).optional() }).strict().optional() }).strict(),
  z.object({ action: z.literal('cancel'), provider }).strict(),
  z.object({ action: z.literal('disconnect'), provider }).strict(),
  z.object({ action: z.literal('trust'), provider, trust: z.boolean() }).strict(),
  z.object({ action: z.literal('status'), provider }).strict(),
])

const shareSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('targets'), runId: z.string().min(1).max(100) }).strict(),
  z.object({ action: z.literal('send'), runId: z.string().min(1).max(100), target: z.enum(['gmail', 'outlook', 'telegram', 'slack', 'discord']), to: z.array(z.string().max(254)).max(10).optional(), subject: z.string().max(300).optional(), includeEvidence: z.boolean().optional() }).strict(),
])

const channelSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('connect'), platform: channelId, botToken: z.string().min(1).max(600), appToken: z.string().max(600).optional() }).strict(),
  z.object({ action: z.literal('pair'), platform: channelId }).strict(),
  z.object({ action: z.literal('cancelPair'), platform: channelId }).strict(),
  z.object({ action: z.literal('unpair'), platform: channelId }).strict(),
  z.object({ action: z.literal('activate'), platform: channelId, hours: z.union([z.literal(0), z.literal(1), z.literal(8), z.literal(24)]) }).strict(),
  z.object({ action: z.literal('deactivate'), platform: channelId }).strict(),
  z.object({ action: z.literal('options'), platform: channelId, screenshots: z.boolean() }).strict(),
  z.object({ action: z.literal('test'), platform: channelId }).strict(),
  z.object({ action: z.literal('disconnect'), platform: channelId }).strict(),
])

export function createIntegrations(deps: IntegrationsDeps): Integrations {
  const broker = deps.broker ?? createBroker({})
  const platforms = new PlatformManager({
    store: deps.store,
    ...(deps.secrets ? { secrets: deps.secrets } : {}),
    connectors: deps.connectors,
    broker,
    ...(deps.openUrl ? { openUrl: deps.openUrl } : {}),
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
    ...(deps.clock ? { clock: deps.clock } : {}),
    ...(deps.log ? { log: deps.log } : {}),
  })
  // the share service is built after the workspace (it needs its tools) but the workspace asks it for the evidence of a SHARE run: a late-bound hook
  let share: ShareService | undefined
  const workspace = new WorkspaceManager({
    store: deps.store,
    ...(deps.secrets ? { secrets: deps.secrets } : {}),
    evidenceFor: async (runId) => share?.evidenceFor(runId),
    config: deps.config,
    ...(deps.registry ? { registry: deps.registry } : {}),
    ...(deps.trustRules ? { trustRules: deps.trustRules } : {}),
    ...(deps.openUrl ? { openUrl: deps.openUrl } : {}),
    onAuthNeeded: (n) => {
      try {
        const chatId = n.runId ? deps.runtime.chatIdOf(n.runId) : undefined
        deps.runtime.emit({ type: 'notice', runId: n.runId ?? '', chatId: chatId ?? '', level: 'warn', tpl: 'connector.auth_required', values: { connector: n.name } })
      } catch {
        /* the panel may not be listening */
      }
    },
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
    ...(deps.clock ? { clock: deps.clock } : {}),
    ...(deps.log ? { log: deps.log } : {}),
    ...(deps.oauthUrls ? { oauthUrls: deps.oauthUrls } : {}),
    ...(deps.callbackPorts ? { callbackPorts: deps.callbackPorts } : {}),
  })
  const channels = new ChannelService({
    store: deps.store,
    ...(deps.secrets ? { secrets: deps.secrets } : {}),
    runtime: deps.runtime,
    activeProfileId: deps.activeProfileId,
    ...(deps.makeTransport ? { makeTransport: deps.makeTransport } : {}),
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
    ...(deps.clock ? { clock: deps.clock } : {}),
    ...(deps.log ? { log: deps.log } : {}),
    ...(deps.renderApprovalImage ? { renderApprovalImage: deps.renderApprovalImage } : {}),
    ...(deps.audit ? { audit: deps.audit } : {}),
  })

  share = new ShareService({
    store: deps.store,
    runtime: deps.runtime,
    workspace,
    channels,
    ...(deps.registry ? { registry: deps.registry } : {}),
    activeProfileId: deps.activeProfileId,
    ...(deps.evidence ? { evidence: deps.evidence } : {}),
    ...(deps.log ? { log: deps.log } : {}),
  })
  const shareSvc = share
  const nudges = new NudgeService({
    store: deps.store,
    runtime: deps.runtime,
    workspace,
    platforms,
    connectors: deps.connectors,
    config: deps.config,
    isShareRun: (id) => shareSvc.isShareRun(id),
    ...(deps.log ? { log: deps.log } : {}),
  })

  const wrap = async (fn: () => Promise<IpcReply> | IpcReply): Promise<IpcReply> => {
    try {
      return await fn()
    } catch (e) {
      // an IntegrationError may carry plain fields next to its message (a daily limit's plan, cap and retry time, `upgrade`): they go to the panel as they are
      if (e instanceof IntegrationError) return fail(e.code, e.message, e.extra)
      if (e instanceof ConnectorError) return fail(e.code, e.message)
      deps.log?.('warn', 'integrations call failed', { error: safeMessage(e) })
      const m = platformErrorOf(e)
      return fail(m.code, m.message)
    }
  }

  async function invoke(name: string, payload: unknown, ctx?: IpcContext): Promise<IpcReply | undefined> {
    switch (name) {
      case 'integrations.list':
        return wrap(async () => ({
          ok: true,
          // R101 parity (ours-only.ts): Pipedream, Composio and Zapier are in neither BrowserOS nor Aside, and neither is "Browse more connectors"
          platforms: (await platforms.list()).filter((p) => !platformHidden(p.id)),
          registry: registryBrowseShown(),
          accounts: workspace.list(),
          channels: channels.list(),
          // `limit` is present only while Acira's daily allowance for managed connectors is used up: the panel shows it and stops polling until it resets
          cloud: { configured: broker.configured, signedIn: broker.signedIn(), ...(limitView(broker.limited()) ? { limit: limitView(broker.limited()) } : {}) },
        }))
      case 'integrations.registry': {
        const r = z.object({ q: z.string().max(80).optional(), cursor: z.string().max(300).optional() }).strict().safeParse(payload ?? {})
        if (!r.success) return invalid(r.error)
        return wrap(async () => ({ ok: true, ...(await searchRegistry({ ...(r.data.q ? { q: r.data.q } : {}), ...(r.data.cursor ? { cursor: r.data.cursor } : {}), ...(deps.fetch ? { fetch: deps.fetch } : {}) })) }))
      }
      case 'integrations.share': {
        if (ctx?.senderIsPanel !== true) return untrusted()
        const r = shareSchema.safeParse(payload)
        if (!r.success) return invalid(r.error)
        const a = r.data
        return wrap(async () => {
          if (a.action === 'targets') return { ok: true, targets: shareSvc.targets(), ...shareSvc.describe(a.runId) }
          const out = await shareSvc.send({ runId: a.runId, target: a.target, ...(a.to ? { to: a.to } : {}), ...(a.subject ? { subject: a.subject } : {}), ...(a.includeEvidence ? { includeEvidence: true } : {}) })
          return { ok: true, ...out }
        })
      }
      case 'integrations.platform': {
        if (ctx?.senderIsPanel !== true) return untrusted()
        // LAND23 (founder rule): no third party sits between the person and an app. Every gateway route (Klavis, Pipedream, Composio, Zapier) is refused here, whatever the panel sends.
        if (!ALLOW_GATEWAY_ROUTES) return fail('not_available', 'Acira connects straight to the app. It does not send your sign-ins or data through another company.')
        const r = platformSchema.safeParse(payload)
        if (!r.success) return invalid(r.error)
        const a = r.data
        return wrap(async () => {
          switch (a.action) {
            case 'connect': return { ok: true, platform: await platforms.connect({ platform: a.platform, mode: a.mode, ...(a.apiKey ? { apiKey: a.apiKey } : {}), ...(a.clientId ? { clientId: a.clientId } : {}), ...(a.clientSecret ? { clientSecret: a.clientSecret } : {}), ...(a.projectId ? { projectId: a.projectId } : {}), ...(a.environment ? { environment: a.environment } : {}) }) }
            case 'disconnect': return { ok: true, platform: await platforms.disconnect(a.platform) }
            case 'klavisApps': return { ok: true, ...(await platforms.klavisConnectApps(a.apps)) }
            case 'klavisStatus': return { ok: true, platform: await platforms.klavisStatus() }
            case 'klavisKey': return { ok: true, platform: await platforms.klavisSubmitKey(a.app, a.apiKey) }
            case 'klavisRemove': return { ok: true, platform: await platforms.klavisRemoveApp(a.app) }
            case 'openLink': return { ok: true, ...(await platforms.openLink(a.platform, a.app)) }
            case 'pipedreamApps': return { ok: true, ...(await platforms.pipedreamApps(a.q ?? '', a.after)) }
            case 'pipedreamConnect': return { ok: true, ...(await platforms.pipedreamConnectApp(a.app)) }
            case 'pipedreamStatus': return { ok: true, ...(await platforms.pipedreamStatus(a.app)) }
            case 'pipedreamRemove': return { ok: true, platform: await platforms.pipedreamRemoveApp(a.app) }
          }
        })
      }
      case 'integrations.account': {
        if (ctx?.senderIsPanel !== true) return untrusted()
        const r = accountSchema.safeParse(payload)
        if (!r.success) return invalid(r.error)
        const a = r.data
        return wrap(async () => {
          switch (a.action) {
            case 'connect': return { ok: true, account: await workspace.connect(a.provider, { services: a.services, ...(a.ownClient ? { ownClient: { clientId: a.ownClient.clientId, ...(a.ownClient.clientSecret ? { clientSecret: a.ownClient.clientSecret } : {}) } } : {}) }) }
            case 'cancel': return { ok: true, account: workspace.cancel(a.provider) }
            case 'disconnect': { const out = await workspace.disconnect(a.provider); return { ok: true, account: out.account, revoked: out.revoked } }
            case 'trust': return { ok: true, account: workspace.setTrustReads(a.provider, a.trust) }
            case 'status': return { ok: true, account: workspace.view(a.provider) }
          }
        })
      }
      case 'integrations.channel': {
        if (ctx?.senderIsPanel !== true) return untrusted()
        const r = channelSchema.safeParse(payload)
        if (!r.success) return invalid(r.error)
        const a = r.data
        return wrap(async () => {
          switch (a.action) {
            case 'connect': return { ok: true, channel: await channels.connect(a.platform, { botToken: a.botToken, ...(a.appToken ? { appToken: a.appToken } : {}) }, scopedProfile() || undefined) }
            case 'pair': { const out = await channels.startPairing(a.platform); return { ok: true, pairing: { code: out.code, expiresAt: out.expiresAt, ...(out.deepLink ? { deepLink: out.deepLink } : {}) }, channel: out.view } }
            case 'cancelPair': return { ok: true, channel: await channels.cancelPairing(a.platform) }
            case 'unpair': return { ok: true, channel: await channels.unpair(a.platform) }
            case 'activate': return { ok: true, channel: await channels.activate(a.platform, a.hours) }
            case 'deactivate': return { ok: true, channel: await channels.deactivate(a.platform) }
            case 'options': return { ok: true, channel: channels.setOptions(a.platform, { screenshots: a.screenshots }) }
            case 'test': await channels.test(a.platform); return { ok: true }
            case 'disconnect': return { ok: true, channel: await channels.disconnect(a.platform) }
          }
        })
      }
      default:
        return undefined
    }
  }

  return {
    platforms,
    workspace,
    channels,
    share: shareSvc,
    nudges,
    dynamicHeaders: (row) => platforms.dynamicHeaders(row),
    invoke,
    setControls: (c) => channels.setControls(c),
    async start() {
      workspace.syncTools()
      nudges.start()
      await channels.start().catch((e) => deps.log?.('warn', 'channels did not start', { error: safeMessage(e) }))
    },
    async dispose() {
      nudges.dispose()
      workspace.dispose()
      await channels.dispose()
    },
  }
}
