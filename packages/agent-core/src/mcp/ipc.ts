// SPDX-License-Identifier: AGPL-3.0-only
// IPC for Stream G: mcp.* connectors.* schedules.* skills.* memory.*  (names are frozen in contracts.ts IPC_INVOKE).
// `createPlatformInvoke(deps)` returns `invoke(name, payload, ctx)`; the lead's composition (`createAgentApp`) routes
// these channel names to it. Every answer is `{ok:true,...}` or `{ok:false, code, message}` (expected errors never
// throw). Anything that grants authority (lease answers, token creation, writing another agent's config, starting a
// connector, saving a schedule/memory/skill from a proposal) requires `ctx.senderIsPanel === true`, which F's bridge
// sets after ITS sender check; the renderer holds no authority of its own.

import { readFileSync } from 'node:fs'
import { z } from 'zod'
import type { Posture, Rule } from '../contracts'
import { ConnectorError, ConnectorManager, type ConnectorInput } from './client'
import { connectorHidden } from '../ours-only'
import { CATALOG, catalogEntry, isListed, type CatalogView } from './connector-catalog'
import { CAN } from './connector-can'
import { companyClientId, isRegistered } from './connector-registrations'
import { OAUTH_CALLBACK_PATH, OAUTH_CALLBACK_PORTS } from './oauth'
import { DirectoryService, GROUP_IDS, allowedByOrg, buildConnector, directoryAllowed, localServersForbidden, orgAllowList, parsePasted, toView, type DirectoryEntry } from './directory'
import {
  ENTRY_NAME,
  HARNESSES,
  applyConnect,
  defaultPathContext,
  disconnect,
  harnessKind,
  harnessName,
  isHarnessId,
  manualSnippets,
  planConnect,
  scanConnection,
  type BridgeLaunch,
  type ConnectPlan,
  type HarnessId,
  type PathContext,
} from './config-writer'
import type { DiscoveryFile } from './discovery'
import { buildMcpb, MCPB_CLIENT } from './mcpb'
import { applySkillInstall, isSkillTarget, planSkillInstall, removeSkillInstall, scanSkill } from './skill-install'
import { LeaseError } from './lease'
import { McpEndpoint } from './server'
import { MemoryError, MemoryService } from '../memory/service'
import { ScheduleError, Scheduler, type ScheduleInput } from '../scheduler/scheduler'
import type { ScheduleSpec } from '../scheduler/rrule'
import { LIBRARY_GROUPS } from '../skills/library'
import { SkillError, SkillService } from '../skills/service'
import { GithubPacks, PackError, type PackFetch } from '../skills/github-pack'
import { TidyError } from '../memory/tidy'
import { scopedProfile } from '../cloud/registry'
import { DISCLOSURE, TeachError, type TeachService } from '../skills/teach'

export interface IpcContext {
  senderIsPanel?: boolean
}

export type IpcResult = { ok: true; [k: string]: unknown } | { ok: false; code: string; message: string }

/** `skills.list` answers a plain array: the panel's composer (`/` menu) reads it as `SkillItem[]`. */
export type IpcReply = IpcResult | unknown[]

export const NOT_HANDLED = Symbol('not_handled')

export interface PlatformIpcDeps {
  endpoint: McpEndpoint
  connectors: ConnectorManager
  scheduler: Scheduler
  memory: MemoryService
  skills: SkillService
  /** "Teach Acira". Absent in builds without a browser host: the teach actions then answer `unavailable`. */
  teach?: TeachService
  pathCtx?: PathContext
  /** AC-15c: how a bridge client (Claude Desktop) launches the Acira bridge program, and the file that holds the current address + its token. */
  bridge?: BridgeLaunch
  discovery?: DiscoveryFile
  /** Which agent configs the person let Acira keep current (their address only) when the port changes. */
  configs?: { add(id: HarnessId): void; remove(id: HarnessId): void }
  version?: string
  /**
   * Native confirmation (main-process dialog) before another program's config file is written. Optional: when absent
   * the panel's own confirm click (`confirmed: true`) is the confirmation.
   */
  confirmConfigWrite?: (plan: ConnectPlan) => Promise<boolean>
  /** Skill packs from GitHub: how the pack fetcher reaches the network (tests inject one; default is the global fetch). */
  githubFetch?: PackFetch
  /** Active profile for skills/schedules created without one. */
  activeProfileId: () => Promise<string> | string
  /** SEC-REAL-2 (round 2): refuses a note / skill / schedule text that looks like a secret. */
  noteRefusal?: (text: string) => string | undefined
  /** R101 MARKET: the connector directory (our verified catalog + the public MCP registry). Absent: Browse all answers `unavailable`. */
  directory?: DirectoryService
  /** R101 MARKET: the person's advanced switch for programs on this computer (off unless the person turned it on). */
  localServers?: { get(): boolean; set(on: boolean): void }
  /** K37-1: something still works in this chat (a task of Acira's own, a scheduled run, a coding agent). A skill started from that chat's message box is then refused, like a message there. Absent: never refused. */
  chatBusy?: (chatId: string) => boolean
  /** K37-1: the one that works there is the person's coding agent. Only the sentence depends on it; the code is the same. */
  codingAgentIn?: (chatId: string) => boolean
}

const fail = (code: string, message: string): IpcResult => ({ ok: false, code, message })
const hostOfUrl = (u?: string): string | undefined => {
  try {
    return u ? new URL(u).host : undefined
  } catch {
    return undefined
  }
}
const untrusted = (): IpcResult => fail('untrusted_sender', 'Only the Acira panel can do this.')
const invalid = (e: z.ZodError): IpcResult => fail('invalid_payload', e.issues[0] ? `${e.issues[0].path.join('.') || 'payload'}: ${e.issues[0].message}` : 'Invalid request.')

const posture = z.enum(['read_only', 'ask_first', 'skip_confirmations'])
const dayCode = z.number().int().min(0).max(6)
const specSchema: z.ZodType<ScheduleSpec> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('once'), date: z.object({ y: z.number().int(), mo: z.number().int(), d: z.number().int() }).strict(), hour: z.number().int(), minute: z.number().int() }).strict(),
  z.object({ kind: z.literal('hourly'), every: z.number().int(), minute: z.number().int() }).strict(),
  z.object({ kind: z.literal('daily'), hour: z.number().int(), minute: z.number().int() }).strict(),
  z.object({ kind: z.literal('weekdays'), hour: z.number().int(), minute: z.number().int() }).strict(),
  z.object({ kind: z.literal('weekly'), day: dayCode, hour: z.number().int(), minute: z.number().int() }).strict(),
]) as never

const ruleSchema = z.custom<Rule>((v) => typeof v === 'object' && v !== null && typeof (v as Rule).actionClass === 'string' && typeof (v as Rule).decision === 'string')

const teachSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('start'), tabId: z.string().max(200).optional() }).strict(),
  z.object({ action: z.literal('stop') }).strict(),
  z.object({ action: z.literal('discard') }).strict(),
  z.object({ action: z.literal('reveal'), stepId: z.string().max(40) }).strict(),
  z
    .object({
      action: z.literal('save'),
      edits: z
        .object({
          name: z.string().max(120).optional(),
          description: z.string().max(400).optional(),
          steps: z
            .array(
              z
                .object({
                  id: z.string().max(40),
                  text: z.string().max(600).optional(),
                  removed: z.boolean().optional(),
                  valueMode: z.enum(['param', 'fixed']).optional(),
                  paramKey: z.string().max(40).optional(),
                  label: z.string().max(120).optional(),
                  keepExample: z.boolean().optional(),
                })
                .strict(),
            )
            .max(300)
            .optional(),
        })
        .strict()
        .optional(),
    })
    .strict(),
])

function mapErr(e: unknown): IpcResult {
  if (e instanceof LeaseError) return fail(e.code, e.code === 'no_origins' ? 'Pick at least one site.' : 'That request is no longer open.')
  // a plan limit says which one and lets the panel offer Upgrade (never a silent failure)
  if (e instanceof ScheduleError && e.code === 'plan_limit') return Object.assign(fail('plan_limit', e.message), { limit: 'schedules', upgrade: true, ...(e.max !== undefined ? { max: e.max } : {}) })
  if (e instanceof ScheduleError && e.notNow) return Object.assign(fail(e.code, e.message), { ...e.notNow }) // RULED 25 Dec 2026 (review round, finding 5): the panel words it in the person's language
  if (e instanceof ConnectorError || e instanceof ScheduleError || e instanceof SkillError || e instanceof MemoryError || e instanceof TeachError || e instanceof TidyError || e instanceof PackError) return fail(e.code, e.message)
  return fail('internal', 'Something went wrong.')
}

/** The entry a directory request is about: from its key (re-read from the registry / catalog now) or from pasted text. The organisation's list is applied here, so no route skips it. */
async function resolveDirectoryEntry(dir: DirectoryService, d: { key?: string | undefined; text?: string | undefined }): Promise<{ ok: true; entry: DirectoryEntry; more?: number } | { ok: false; error: IpcResult }> {
  let entry: DirectoryEntry | undefined
  let more: number | undefined
  if (d.text !== undefined && d.text.trim()) {
    const pr = parsePasted(d.text)
    if (!pr.ok) return { ok: false, error: fail(pr.code, pr.message) }
    entry = pr.entry
    more = pr.more
  } else if (d.key) {
    entry = await dir.resolve(d.key)
    if (!entry) return { ok: false, error: fail('not_found', 'That entry is not in the directory (any more).') }
  } else {
    return { ok: false, error: fail('invalid', 'Nothing to look up.') }
  }
  const registryName = entry.source === 'registry' ? entry.key.slice('registry:'.length) : undefined
  if (!allowedByOrg({ ...(registryName ? { registryName } : {}), ...(entry.catalogId ? { catalogId: entry.catalogId } : {}), ...(entry.runsOn.host ? { host: entry.runsOn.host } : {}) })) {
    return { ok: false, error: fail('not_allowed', 'Your organisation does not allow this connector.') }
  }
  return { ok: true, entry, ...(more ? { more } : {}) }
}

export function createPlatformInvoke(deps: PlatformIpcDeps): (name: string, payload: unknown, ctx?: IpcContext) => Promise<IpcReply | typeof NOT_HANDLED> {
  const pathCtx: PathContext = { ...(deps.pathCtx ?? defaultPathContext()), ...(deps.bridge ? { bridge: deps.bridge } : {}) }
  const { endpoint, connectors, scheduler, memory, skills, teach } = deps
  const packs = new GithubPacks(deps.githubFetch ? { fetch: deps.githubFetch } : {})

  const teachAction = async (t: z.infer<typeof teachSchema>): Promise<IpcResult> => {
    if (!teach) return fail('unavailable', 'Teaching is not available in this build.')
    switch (t.action) {
      case 'start':
        return { ok: true, teach: await teach.start(t.tabId), disclosure: DISCLOSURE }
      case 'stop':
        return { ok: true, teach: await teach.stop() }
      case 'discard':
        return { ok: true, teach: teach.discard() }
      case 'reveal': {
        // The one way a typed value reaches the panel: the user pressed Show on that value.
        const v = teach.reveal(t.stepId)
        return v === undefined ? fail('not_found', 'That value is not available.') : { ok: true, value: v }
      }
      case 'save':
        return { ok: true, skill: teach.save(t.edits ?? {}) }
    }
  }

  const harnessScans = async () => {
    const url = endpoint.endpoint
    const out = []
    for (const h of HARNESSES) {
      const scanned = await scanConnection(
        h.id,
        {
          url,
          tokenOk: (t) => !!endpoint.pairings.peek(t),
          bridgeOk: (client) => {
            const tok = deps.discovery?.read()?.clients[client]?.token
            return !!tok && !!endpoint.pairings.peek(tok)
          },
        },
        pathCtx,
      )
      // agents that read a skill / instructions file also report whether Acira's is installed there
      out.push(isSkillTarget(h.id) ? { ...scanned, skill: await scanSkill(h.id, pathCtx) } : scanned)
    }
    return out
  }

  const statusResult = async (scan: boolean): Promise<IpcResult> => ({
    ok: true,
    ...endpoint.status(),
    harnesses: scan ? await harnessScans() : [],
    snippetTemplate: endpoint.endpoint ? manualSnippets(endpoint.endpoint, '<your token>', deps.bridge) : undefined,
    ...(deps.discovery ? { discoveryFile: deps.discovery.file } : {}),
    bridgeAvailable: !!deps.bridge,
  })

  /** SEC-REAL-2: the profile of the window asking (Memory is per browser profile); undefined when it cannot be told: every note is then listed. */
  const profileOfWindow = async (): Promise<string | undefined> => {
    try {
      // ACCT4: the asking window's own profile (set by the shell, ambient for this call) first; the focused profile only when no window profile is known (in-process callers)
      return scopedProfile() || (await deps.activeProfileId()) || undefined
    } catch {
      return undefined
    }
  }

  const handlers: Record<string, (payload: unknown, ctx: IpcContext | undefined) => Promise<IpcReply>> = {
    // ---------------------------------------------------------------------------------------------- mcp.*
    'mcp.status': async (p) => {
      const r = z.object({ scan: z.boolean().optional() }).strict().safeParse(p ?? {})
      return r.success ? statusResult(r.data.scan === true) : invalid(r.error)
    },

    'mcp.toggle': async (p, ctx) => {
      if (ctx?.senderIsPanel !== true) return untrusted()
      const r = z.object({ enabled: z.boolean() }).strict().safeParse(p)
      if (!r.success) return invalid(r.error)
      try {
        if (r.data.enabled) await endpoint.start()
        else await endpoint.stop()
      } catch {
        return fail('listen_failed', 'Acira could not open its local agent port.')
      }
      return statusResult(true)
    },

    'mcp.pair': async (p, ctx) => {
      if (ctx?.senderIsPanel !== true) return untrusted()
      const r = z.object({ client: z.string().min(1).max(64).optional(), pairingId: z.string().optional() }).strict().safeParse(p)
      if (!r.success) return invalid(r.error)
      if (!endpoint.endpoint) return fail('not_running', 'Turn on "Let agents connect" first.')
      const made = r.data.pairingId ? await endpoint.rotate(r.data.pairingId) : endpoint.pair(r.data.client ?? 'Other')
      if (!made) return fail('unknown_pairing', 'No such pairing.')
      // A bridge client (Claude Desktop) keeps no token in its own config: its token lives in the discovery file.
      if (deps.discovery && (made.pairing.client === MCPB_CLIENT || HARNESSES.some((h) => h.name === made.pairing.client && harnessKind(h.id) === 'bridge'))) deps.discovery.setClientToken(made.pairing.client, made.token)
      // The token is returned ONCE (to copy a snippet). Only its hash is kept.
      return { ok: true, pairing: made.pairing, token: made.token, snippets: manualSnippets(endpoint.endpoint, made.token, deps.bridge) }
    },

    'mcp.revoke': async (p, ctx) => {
      if (ctx?.senderIsPanel !== true) return untrusted()
      const r = z.object({ pairingId: z.string() }).strict().safeParse(p)
      if (!r.success) return invalid(r.error)
      return (await endpoint.revoke(r.data.pairingId)) ? { ok: true } : fail('unknown_pairing', 'No such pairing.')
    },

    'mcp.connect': async (p, ctx) => {
      const r = z
        .object({ harness: z.string(), step: z.enum(['plan', 'write', 'disconnect', 'mcpb', 'skill_plan', 'skill_write', 'skill_remove']), confirmed: z.boolean().optional() })
        .strict()
        .safeParse(p)
      if (!r.success) return invalid(r.error)
      const { harness, step } = r.data
      if (!isHarnessId(harness)) return fail('unknown_agent', 'Unsupported agent.')
      if (step === 'plan') {
        // What the confirm dialog shows: the exact file and entry. No token yet.
        return { ok: true, plan: await planConnect(harness, pathCtx, endpoint.endpoint) }
      }
      if (step === 'skill_plan' || step === 'skill_write' || step === 'skill_remove') {
        // The Acira skill (instructions) for coding agents: the plan needs no authority; writing and removing are user-confirmed, panel-only.
        if (!isSkillTarget(harness)) return fail('unknown_agent', 'Acira has no skill folder to write for that agent.')
        if (step === 'skill_plan') return { ok: true, skill: await planSkillInstall(harness, pathCtx) }
        if (ctx?.senderIsPanel !== true) return untrusted()
        if (r.data.confirmed !== true) return fail('not_confirmed', 'Confirm the change first.')
        try {
          if (step === 'skill_remove') {
            const d = await removeSkillInstall(harness, pathCtx)
            return { ok: true, removed: d.removed, file: d.file, ...(d.backup ? { backup: d.backup } : {}) }
          }
          const sp = await planSkillInstall(harness, pathCtx)
          if (sp.blocked) return fail('blocked', sp.blocked)
          if (
            deps.confirmConfigWrite &&
            !(await deps.confirmConfigWrite({
              harness,
              name: `${sp.name} (Acira skill)`,
              file: sp.file,
              fileExists: sp.fileExists,
              format: 'json',
              entryText: sp.text,
              existingEntry: sp.state !== 'not_installed',
              rewritesFormatting: false,
              restartHint: sp.restartHint,
              disclosure: sp.disclosure,
              kind: 'http',
              keepsAddressCurrent: false,
            }))
          ) {
            return fail('declined', 'You did not confirm the change.')
          }
          const res = await applySkillInstall(harness, pathCtx)
          return { ok: true, file: res.file, ...(res.backup ? { backup: res.backup } : {}), created: res.created, updated: res.updated, restartHint: sp.restartHint }
        } catch (e) {
          return fail('write_failed', e instanceof Error && /Acira did not write|marker/.test(e.message) ? e.message : 'Acira could not write that file. Copy the text into your agent by hand.')
        }
      }
      if (ctx?.senderIsPanel !== true) return untrusted()
      if (step === 'disconnect') {
        let d: Awaited<ReturnType<typeof disconnect>>
        try {
          d = await disconnect(harness, pathCtx)
        } catch {
          return fail('write_failed', 'Acira could not edit that config file (it is not in a shape Acira can change safely). Remove the "acira" entry by hand.')
        }
        const pairing = endpoint.pairings.activeForClient(harnessName(harness))
        if (pairing) await endpoint.revoke(pairing.id)
        deps.configs?.remove(harness)
        return { ok: true, removed: d.removed, file: d.file }
      }
      if (step === 'mcpb') {
        // The Claude Desktop extension bundle: no address, no token inside; its token goes to the discovery file.
        if (harness !== 'claude-desktop') return fail('unknown_agent', 'Only Claude Desktop uses an extension bundle.')
        if (r.data.confirmed !== true) return fail('not_confirmed', 'Confirm first.')
        if (!endpoint.endpoint) return fail('not_running', 'Turn on "Let agents connect" first.')
        if (!deps.bridge || !deps.discovery) return fail('unavailable', 'This build has no Acira bridge program.')
        let source: string
        try {
          source = readFileSync(deps.bridge.script ?? deps.bridge.args[0]!, 'utf8')
        } catch {
          return fail('unavailable', 'Acira could not read its bridge program.')
        }
        const existing = endpoint.pairings.activeForClient(MCPB_CLIENT)
        const made = existing ? await endpoint.rotate(existing.id) : endpoint.pair(MCPB_CLIENT)
        if (!made) return fail('internal', 'Could not create the access token.')
        deps.discovery.setClientToken(MCPB_CLIENT, made.token)
        const bundle = buildMcpb({ bridgeSource: source, version: deps.version ?? '0.1.0' })
        return { ok: true, mcpb: { fileName: 'acira.mcpb', base64: bundle.toString('base64'), client: MCPB_CLIENT }, restartHint: 'Open the file with Claude Desktop (double-click it, or Settings > Extensions > Advanced > Install extension), then approve it.' }
      }
      // write
      if (r.data.confirmed !== true) return fail('not_confirmed', 'Confirm the change first.')
      if (!endpoint.endpoint) return fail('not_running', 'Turn on "Let agents connect" first.')
      const plan = await planConnect(harness, pathCtx, endpoint.endpoint)
      if (plan.blocked) return fail('blocked', plan.blocked)
      if (deps.confirmConfigWrite && !(await deps.confirmConfigWrite(plan))) return fail('declined', 'You did not confirm the change.')
      const existing = endpoint.pairings.activeForClient(harnessName(harness))
      const made = existing ? await endpoint.rotate(existing.id) : endpoint.pair(harnessName(harness))
      if (!made) return fail('internal', 'Could not create the access token.')
      try {
        // A bridge client keeps its token in the discovery file (written BEFORE its config entry, so a started agent can already authenticate).
        if (harnessKind(harness) === 'bridge') {
          if (!deps.discovery) throw new Error('no discovery file')
          deps.discovery.setClientToken(harnessName(harness), made.token)
        }
        const res = await applyConnect(harness, { url: endpoint.endpoint, token: made.token }, pathCtx)
        // consent given at the confirm step: if the port changes later Acira may update THIS entry's address
        if (harnessKind(harness) === 'http') deps.configs?.add(harness)
        return { ok: true, file: res.file, backup: res.backup, created: res.created, restartHint: plan.restartHint, entry: ENTRY_NAME, kind: plan.kind }
      } catch {
        // Nothing was written: do not leave a live token nobody holds.
        await endpoint.revoke(made.pairing.id)
        return fail('write_failed', 'Acira could not write that config file. Use the copy-paste snippet instead.')
      }
    },

    'mcp.leaseAnswer': async (p, ctx) => {
      if (ctx?.senderIsPanel !== true) return untrusted()
      const r = z
        .object({
          pairingId: z.string().optional(),
          requestId: z.string().optional(),
          approve: z.boolean(),
          origins: z.array(z.string().max(200)).max(20).optional(),
          allowActions: z.boolean().optional(),
          durationMin: z.number().min(1).max(240).optional(),
          anySite: z.boolean().optional(),
        })
        .strict()
        .safeParse(p)
      if (!r.success) return invalid(r.error)
      // MCP10: a card is one request; a press without its requestId is refused (fail closed)
      if (!r.data.requestId) return fail('invalid_payload', 'requestId is required.')
      // ACCT6: the card belongs to the profile it was shown in; only a window of THAT profile may answer it (the profile comes from the asking window, never from the payload). Another profile's answer is refused and the card stays pending.
      const card = endpoint.leases.listPending().find((x) => x.requestId === r.data.requestId)
      if (card?.profile.profileId && scopedProfile() !== card.profile.profileId) return fail('forbidden', 'This access card belongs to another browser profile. Answer it in the Acira panel of the profile it was shown in.')
      try {
        const lease = endpoint.leases.answer({
          pairingId: r.data.pairingId,
          requestId: r.data.requestId,
          approve: r.data.approve,
          origins: r.data.origins,
          allowActions: r.data.allowActions,
          durationMs: r.data.durationMin ? r.data.durationMin * 60_000 : undefined,
          anySite: r.data.anySite,
        })
        return { ok: true, lease }
      } catch (e) {
        return mapErr(e)
      }
    },

    // ----------------------------------------------------------------------------------------- connectors.*
    'connectors.list': async (p) => {
      const r = z.object({ refresh: z.boolean().optional(), id: z.string().optional(), catalog: z.boolean().optional() }).strict().safeParse(p ?? {})
      if (!r.success) return invalid(r.error)
      try {
        if (r.data.refresh && r.data.id) await connectors.refresh(r.data.id)
        const list = connectors.list()
        if (!r.data.catalog) return { ok: true, connectors: list }
        // LAND23 (c): what the organisation's managed policy does to connectors, so Settings shows it locked (the engine and the add path enforce it, whatever the panel shows)
        const managed = { directory: directoryAllowed(), restricted: orgAllowList() !== undefined, localServers: !localServersForbidden() }
        // The one-click catalog (data only) with what is already added, and the redirect address a vendor app must allow.
        // R101 parity: the apps neither BrowserOS nor Aside lists are not offered (ours-only.ts); one already added stays in `connectors`
        // R101 connectors: only what is verified from the vendor's own page (or an honest "works in your signed-in tab" row) is offered; `can` is the plain-words summary.
        const offered = CATALOG.filter((c) => !connectorHidden(c.id) && isListed(c) && allowedByOrg({ catalogId: c.id, ...(hostOfUrl(c.url) ? { host: hostOfUrl(c.url)! } : {}) })).map((c) => {
          const added = list.find((x) => x.catalogId === c.id)
          return { ...c, registered: isRegistered(c), ...(CAN[c.id] ? { can: CAN[c.id] } : {}), ...(added ? { addedAs: added.id } : {}) }
        })
        // R101 CONN-ONLY: the list holds real direct connections only (the catalog has no other kind of row).
        const catalog: CatalogView[] = offered
        return { ok: true, connectors: list, catalog, managed, redirectUrl: `http://127.0.0.1:${OAUTH_CALLBACK_PORTS[0]}${OAUTH_CALLBACK_PATH}` }
      } catch (e) {
        return mapErr(e)
      }
    },

    'connectors.add': async (p, ctx) => {
      if (ctx?.senderIsPanel !== true) return untrusted()
      // One click from the catalog: the entry says the address and the sign-in method; the person supplies only what it needs.
      if (p && typeof p === 'object' && 'catalogId' in p) {
        const c = z
          .object({
            catalogId: z.string().max(40),
            url: z.string().max(2048).optional(),
            token: z.string().max(4096).optional(),
            oauthClientId: z.string().max(300).optional(),
            oauthClientSecret: z.string().max(1000).optional(),
            trustReads: z.boolean().optional(),
          })
          .strict()
          .safeParse(p)
        if (!c.success) return invalid(c.error)
        const entry = catalogEntry(c.data.catalogId)
        if (!entry) return fail('not_found', 'No such catalog entry.')
        if (!allowedByOrg({ catalogId: entry.id, ...(hostOfUrl(entry.url ?? entry.urlHint) ? { host: hostOfUrl(entry.url ?? entry.urlHint)! } : {}) })) return fail('not_allowed', 'Your organisation does not allow this connector.')
        const trustReads = c.data.trustReads ?? entry.trustReadsDefault
        try {
          let input: ConnectorInput
          if (entry.auth === 'personal_url') {
            if (!c.data.url) return fail('invalid', `Paste your ${entry.name} address.`)
            input = { name: entry.id, transport: 'http', url: c.data.url.trim(), secretUrl: true, catalogId: entry.id, trustReads }
          } else if (entry.auth === 'token') {
            if (!c.data.token?.trim()) return fail('invalid', `Paste your ${entry.name} access token.`)
            const h = entry.tokenHeader ?? { name: 'Authorization', prefix: 'Bearer ' }
            input = { name: entry.id, transport: 'http', url: entry.url, headers: { [h.name]: `${h.prefix ?? ''}${c.data.token.trim()}` }, catalogId: entry.id, trustReads }
          } else if (entry.auth === 'oauth_client') {
            // the person's own app when they typed one; else the one Acira's company registered with this vendor (none in a build without it: the row says so and the panel never sends this)
            const clientId = c.data.oauthClientId?.trim() || companyClientId(entry.id)
            if (!clientId) return fail('invalid', `${entry.name} is not available yet: no app is registered with it. Paste the client id of your own ${entry.name} app to connect.`)
            input = { name: entry.id, transport: 'http', url: entry.url, auth: 'oauth', oauthClientId: clientId, ...(c.data.oauthClientSecret ? { oauthClientSecret: c.data.oauthClientSecret } : {}), catalogId: entry.id, trustReads }
          } else {
            input = { name: entry.id, transport: 'http', url: entry.url, auth: 'oauth', catalogId: entry.id, trustReads }
          }
          return { ok: true, connector: connectors.add(input) }
        } catch (e) {
          return mapErr(e)
        }
      }
      const r = z
        .object({
          name: z.string().min(1).max(60),
          transport: z.enum(['http', 'stdio']),
          url: z.string().max(2048).optional(),
          headers: z.record(z.string().max(100), z.string().max(4096)).optional(),
          command: z.string().max(1024).optional(),
          args: z.array(z.string().max(2048)).max(64).optional(),
          env: z.record(z.string().max(100), z.string().max(4096)).optional(),
          trustReads: z.boolean().optional(),
          // sign in with OAuth instead of static headers (web address only)
          auth: z.literal('oauth').optional(),
          oauthClientId: z.string().max(300).optional(),
          oauthClientSecret: z.string().max(1000).optional(),
          scope: z.string().max(500).optional(),
        })
        .strict()
        .safeParse(p)
      if (!r.success) return invalid(r.error)
      // R101 MARKET: the organisation's list covers every way of adding (a program on this computer is in no list), and its ban on programs
      if (orgAllowList() && (r.data.transport === 'stdio' || !allowedByOrg({ ...(hostOfUrl(r.data.url) ? { host: hostOfUrl(r.data.url)! } : {}) }))) return fail('not_allowed', 'Your organisation does not allow this connector.')
      if (r.data.transport === 'stdio' && localServersForbidden()) return fail('not_allowed', 'Your organization does not allow programs on this computer.')
      try {
        // Added but NOT started: the panel shows `commandLine` and asks for confirmation first.
        return { ok: true, connector: connectors.add(r.data) }
      } catch (e) {
        return mapErr(e)
      }
    },

    // ----------------------------------------------------------------------------------- connectors.directory* (R101 MARKET)
    'connectors.directory': async (p) => {
      const r = z
        .object({
          query: z.string().max(100).optional(),
          group: z.enum(GROUP_IDS as unknown as [string, ...string[]]).optional(),
          show: z.enum(['all', 'checked', 'verified', 'community']).optional(),
          cursor: z.string().max(300).optional(),
          refresh: z.boolean().optional(),
        })
        .strict()
        .safeParse(p ?? {})
      if (!r.success) return invalid(r.error)
      if (!deps.directory) return fail('unavailable', 'The directory is not available in this build.')
      const out = await deps.directory.list(r.data as never)
      return { ...out, policy: deps.directory.policy(), localServers: { enabled: deps.localServers?.get() ?? false, forbidden: localServersForbidden() }, groups: GROUP_IDS }
    },

    // What an entry is, before anything is connected: who publishes it, where it runs, how it signs in (one anonymous "initialize" request when that is not declared).
    'connectors.directory.entry': async (p) => {
      const r = z.object({ key: z.string().max(220).optional(), text: z.string().max(60_000).optional() }).strict().safeParse(p ?? {})
      if (!r.success) return invalid(r.error)
      if (!deps.directory) return fail('unavailable', 'The directory is not available in this build.')
      const got = await resolveDirectoryEntry(deps.directory, r.data)
      if (!got.ok) return got.error
      const e = got.entry
      let probe
      if (e.transport === 'remote' && e.auth === 'unknown' && e.url && !e.blocked) probe = await deps.directory.probe(e.url)
      return { ok: true, entry: toView(e), ...(probe ? { probe } : {}), ...(got.more ? { more: got.more } : {}), localServers: { enabled: deps.localServers?.get() ?? false, forbidden: localServersForbidden() } }
    },

    // Add what the person chose. The address, the headers and every typed value are re-read HERE (never taken from the panel's copy); the connector is added NOT started
    // and with its reads NOT trusted: the exact address / command is shown and the person confirms it (connectors.toggle) like for any connector.
    'connectors.directory.add': async (p, ctx) => {
      if (ctx?.senderIsPanel !== true) return untrusted()
      const r = z
        .object({
          key: z.string().max(220).optional(),
          text: z.string().max(60_000).optional(),
          values: z.record(z.string().max(160), z.string().max(4096)).optional(),
          auth: z.enum(['oauth', 'none', 'token']).optional(),
        })
        .strict()
        .safeParse(p ?? {})
      if (!r.success) return invalid(r.error)
      if (!deps.directory) return fail('unavailable', 'The directory is not available in this build.')
      if (Object.keys(r.data.values ?? {}).length > 40) return fail('invalid_payload', 'Too many values.')
      const got = await resolveDirectoryEntry(deps.directory, r.data)
      if (!got.ok) return got.error
      if (got.entry.source === 'acira') return fail('invalid', 'Use the ready-made connect for this one.')
      const built = buildConnector(got.entry, { ...(r.data.values ? { values: r.data.values } : {}), ...(r.data.auth ? { auth: r.data.auth } : {}) }, { localServersEnabled: deps.localServers?.get() === true })
      if (!built.ok) return fail(built.code, built.message)
      try {
        return { ok: true, connector: connectors.add(built.built as ConnectorInput) }
      } catch (e) {
        return mapErr(e)
      }
    },

    // The advanced switch for programs on this computer. Off by default; the organisation can forbid it; turning it off stops what is running.
    'connectors.directory.settings': async (p, ctx) => {
      const r = z.object({ localServers: z.boolean().optional() }).strict().safeParse(p ?? {})
      if (!r.success) return invalid(r.error)
      if (r.data.localServers !== undefined) {
        if (ctx?.senderIsPanel !== true) return untrusted()
        if (r.data.localServers && localServersForbidden()) return fail('not_allowed', 'Your organization does not allow programs on this computer.')
        deps.localServers?.set(r.data.localServers)
        if (!r.data.localServers) await connectors.stopLocalServers()
      }
      return { ok: true, localServers: { enabled: deps.localServers?.get() ?? false, forbidden: localServersForbidden() } }
    },

    'connectors.remove': async (p, ctx) => {
      if (ctx?.senderIsPanel !== true) return untrusted()
      const r = z.object({ id: z.string() }).strict().safeParse(p)
      if (!r.success) return invalid(r.error)
      await connectors.remove(r.data.id)
      return { ok: true }
    },

    'connectors.toggle': async (p, ctx) => {
      if (ctx?.senderIsPanel !== true) return untrusted()
      const r = z
        .object({
          id: z.string(),
          enabled: z.boolean().optional(),
          trustReads: z.boolean().optional(),
          confirmCommandLine: z.string().optional(),
          /** Sign in (opens the authorization page), cancel one in progress, or disconnect (revoke + forget the tokens). */
          oauth: z.enum(['connect', 'cancel', 'disconnect']).optional(),
          /** Read-only tools to keep asking about (tool names as the server lists them). */
          askTools: z.array(z.string().max(200)).max(200).optional(),
          /** AC-07c: tools switched OFF for this connector (tool names as the server lists them; replaces the list). */
          disabledTools: z.array(z.string().max(200)).max(500).optional(),
          /** R101 connectors: "Only read": every tool that is not a read is left out. */
          readOnlyMode: z.boolean().optional(),
          /** The person reviewed the diff of changed tools and accepts them. */
          acceptChanges: z.boolean().optional(),
        })
        .strict()
        .safeParse(p)
      if (!r.success) return invalid(r.error)
      try {
        let v = connectors.get(r.data.id)
        if (!v) return fail('not_found', 'No such connector.')
        let revoked: string | undefined
        if (r.data.confirmCommandLine !== undefined) v = await connectors.confirm(r.data.id, r.data.confirmCommandLine)
        if (r.data.acceptChanges === true) v = connectors.acceptToolChanges(r.data.id)
        if (r.data.trustReads !== undefined) v = connectors.setTrustReads(r.data.id, r.data.trustReads)
        if (r.data.askTools !== undefined) v = connectors.setAskTools(r.data.id, r.data.askTools)
        if (r.data.disabledTools !== undefined) v = connectors.setDisabledTools(r.data.id, r.data.disabledTools)
        if (r.data.readOnlyMode !== undefined) v = connectors.setReadOnlyMode(r.data.id, r.data.readOnlyMode)
        if (r.data.enabled !== undefined) v = await connectors.setEnabled(r.data.id, r.data.enabled)
        if (r.data.oauth === 'connect') v = await connectors.startSignIn(r.data.id)
        else if (r.data.oauth === 'cancel') v = connectors.cancelSignIn(r.data.id)
        else if (r.data.oauth === 'disconnect') {
          const out = await connectors.signOut(r.data.id)
          v = out.connector
          revoked = out.revoked
        }
        return { ok: true, connector: v, ...(revoked ? { revoked } : {}) }
      } catch (e) {
        return mapErr(e)
      }
    },

    // ----------------------------------------------------------------------------------------- schedules.*
    'schedules.list': async (p) => {
      // The last runs of one schedule: status, time, a receipt line, the chat to open.
      if (p && typeof p === 'object' && 'history' in p) {
        const h = z.object({ history: z.object({ scheduleId: z.string().max(80), limit: z.number().int().min(1).max(30).optional() }).strict() }).strict().safeParse(p)
        if (!h.success) return invalid(h.error)
        return { ok: true, history: scheduler.historyView(h.data.history.scheduleId, h.data.history.limit) }
      }
      return {
        ok: true,
        schedules: scheduler.list(),
        missed: scheduler.missed(),
        proposals: scheduler.pendingProposals(),
        startAtLogin: scheduler.startAtLogin,
      }
    },

    'schedules.upsert': async (p, ctx) => {
      if (ctx?.senderIsPanel !== true) return untrusted()
      const r = z
        .object({
          schedule: z
            .object({
              id: z.string().optional(),
              // RULED 25 Dec 2026 (F7): the scheduler refuses a name or a text that is too long in a plain sentence; these are only the transport's own bounds
              title: z.string().max(100_000),
              prompt: z.string().max(1_000_000),
              spec: specSchema.optional(),
              rrule: z.string().max(200).optional(),
              profileId: z.string().optional(),
              posture: posture.optional(),
              skillId: z.string().optional(),
              enabled: z.boolean().optional(),
            })
            .strict()
            .optional(),
          enable: z.object({ id: z.string(), enabled: z.boolean() }).strict().optional(),
          runNow: z.string().optional(),
          startAtLogin: z.boolean().optional(),
        })
        .strict()
        .safeParse(p)
      if (!r.success) return invalid(r.error)
      try {
        if (r.data.startAtLogin !== undefined) await scheduler.setStartAtLogin(r.data.startAtLogin)
        if (r.data.enable) scheduler.setEnabled(r.data.enable.id, r.data.enable.enabled)
        let startedChat: string | undefined
        if (r.data.runNow) {
          const run = await scheduler.runNow({ scheduleId: r.data.runNow })
          if (!run) return fail('not_found', 'No such schedule.')
          startedChat = scheduler.chatOf(run.runId)
        }
        let saved
        if (r.data.schedule) {
          const s = r.data.schedule
          // ACCT4 (M1): a schedule belongs to the asking window's profile and runs under THAT profile's account. A profile id in the payload may only repeat it, never choose another one.
          const win = scopedProfile()
          if (win && s.profileId && s.profileId !== win) return fail('forbidden', 'This schedule belongs to another browser profile.')
          const input: ScheduleInput = { ...s, profileId: win ?? s.profileId ?? (await deps.activeProfileId()) } as ScheduleInput
          saved = scheduler.upsert(input)
        }
        return { ok: true, ...(saved ? { schedule: saved } : {}), ...(startedChat ? { chatId: startedChat } : {}), schedules: scheduler.list(), startAtLogin: scheduler.startAtLogin }
      } catch (e) {
        return mapErr(e)
      }
    },

    'schedules.delete': async (p, ctx) => {
      if (ctx?.senderIsPanel !== true) return untrusted()
      const r = z.object({ id: z.string() }).strict().safeParse(p)
      if (!r.success) return invalid(r.error)
      scheduler.delete(r.data.id)
      return { ok: true }
    },

    'schedules.answer': async (p, ctx) => {
      if (ctx?.senderIsPanel !== true) return untrusted()
      const r = z
        .discriminatedUnion('kind', [
          z
            .object({
              kind: z.literal('proposal'),
              proposalId: z.string(),
              save: z.boolean(),
              /** The exact task text the card showed (S3 / SC-12): required to save a task the agent wrote, unless the person edited the text. */
              confirmPrompt: z.string().max(8000).optional(),
              edits: z.object({ title: z.string().optional(), prompt: z.string().optional(), spec: specSchema.optional(), posture: posture.optional() }).strict().optional(),
            })
            .strict(),
          z.object({ kind: z.literal('missed'), scheduleRunId: z.string(), action: z.enum(['run_now', 'dismiss']) }).strict(),
        ])
        .safeParse(p)
      if (!r.success) return invalid(r.error)
      try {
        if (r.data.kind === 'proposal') {
          const saved = scheduler.answerProposal({ proposalId: r.data.proposalId, save: r.data.save, ...(r.data.confirmPrompt !== undefined ? { confirmPrompt: r.data.confirmPrompt } : {}), edits: r.data.edits })
          return { ok: true, ...(saved ? { schedule: saved } : {}) }
        }
        if (r.data.action === 'dismiss') {
          scheduler.dismissMissed(r.data.scheduleRunId)
          return { ok: true }
        }
        const run = await scheduler.runNow({ scheduleRunId: r.data.scheduleRunId })
        const chatId = scheduler.chatOf(run?.runId)
        return run ? { ok: true, run, ...(chatId ? { chatId } : {}) } : fail('not_found', 'That missed run is gone.')
      } catch (e) {
        return mapErr(e)
      }
    },

    // -------------------------------------------------------------------------------------------- skills.*
    'skills.list': async (p, ctx) => {
      const r = z.object({ prefix: z.string().max(80).optional(), library: z.boolean().optional(), teach: z.boolean().optional(), export: z.string().max(80).optional() }).strict().safeParse(p ?? {})
      if (!r.success) return invalid(r.error)
      // Sharing: one skill as a JSON file (the panel saves it). Only the panel may ask.
      if (r.data.export) {
        if (ctx?.senderIsPanel !== true) return untrusted()
        try {
          return { ok: true, ...skills.exportOne(r.data.export) }
        } catch (e) {
          return mapErr(e)
        }
      }
      // The teach session: counts and the masked draft, never a typed value.
      if (r.data.teach) return teach ? { ok: true, teach: teach.status(), disclosure: DISCLOSURE } : fail('unavailable', 'Teaching is not available in this build.')
      // The built-in gallery: groups + cards (templates; nothing runs from listing).
      if (r.data.library) return { ok: true, groups: LIBRARY_GROUPS, cards: skills.library() }
      // A plain array (see IpcReply): name, description, id for the `/` menu; the rules stay in main until the skill runs.
      return skills.list().filter((k) => !r.data.prefix || k.name.toLowerCase().includes(r.data.prefix.toLowerCase()))
    },

    'skills.save': async (p, ctx) => {
      if (ctx?.senderIsPanel !== true) return untrusted()
      const r = z
        .object({
          id: z.string().optional(),
          fromRunId: z.string().optional(),
          /** "Add to My skills" from the gallery: a copy of a built-in skill with these values filled in. */
          libraryId: z.string().max(80).optional(),
          params: z.record(z.string().max(60), z.string().max(2000)).optional(),
          /** A copy of one of MY skills with the values filled in (for a schedule). */
          instantiateId: z.string().max(80).optional(),
          /** "Teach Acira": start / stop / discard / reveal / save. Recording the user's tab needs the panel as sender. */
          teach: teachSchema.optional(),
          /** Sharing: review a skill FILE (nothing stored), then save what the person reviewed (rules can only be unticked), or discard. */
          import: z
            .discriminatedUnion('action', [
              z.object({ action: z.literal('review'), text: z.string().max(250_000) }).strict(),
              z.object({ action: z.literal('save'), reviewId: z.string().max(80), keepRules: z.array(z.number().int().min(0).max(200)).max(200).optional(), acknowledge: z.boolean().optional(), name: z.string().max(120).optional() }).strict(),
              z.object({ action: z.literal('discard'), reviewId: z.string().max(80) }).strict(),
              /** A skill pack from GitHub: fetch and list it (nothing stored), then review ONE skill of it through the same review as a file. */
              z.object({ action: z.literal('pack_fetch'), url: z.string().max(300) }).strict(),
              z.object({ action: z.literal('pack_review'), packId: z.string().max(80), path: z.string().max(400) }).strict(),
            ])
            .optional(),
          name: z.string().max(100).default(''),
          description: z.string().max(400).optional(),
          prompt: z.string().max(8000).optional(),
          /** The steps of a skill taught by showing (keeps its {{placeholders}}); see SkillService.update. */
          template: z.string().max(8000).optional(),
          startUrl: z.string().max(2048).optional(),
          taskRules: z.array(ruleSchema).max(12).optional(),
          posture: posture.optional(),
        })
        .strict()
        .safeParse(p)
      if (!r.success) return invalid(r.error)
      const d = r.data
      try {
        if (d.teach) return await teachAction(d.teach)
        if (d.import) {
          const im = d.import
          if (im.action === 'review') return { ok: true, review: skills.importReview(im.text) }
          if (im.action === 'pack_fetch') return { ok: true, pack: await packs.fetchPack(im.url) }
          if (im.action === 'pack_review') {
            const pr = packs.review(im.packId, im.path)
            const view = skills.importReview(pr.text)
            return { ok: true, review: { ...view, notes: [...pr.notes, ...view.notes], droppedRules: view.droppedRules + pr.droppedAllowRules }, source: pr.source }
          }
          if (im.action === 'discard') {
            skills.importDiscard(im.reviewId)
            return { ok: true }
          }
          return { ok: true, skill: skills.importSave(im.reviewId, { keepRules: im.keepRules, acknowledge: im.acknowledge, name: im.name }) }
        }
        if (d.instantiateId) return { ok: true, skill: skills.instantiate(d.instantiateId, d.params ?? {}) }
        if (d.libraryId) return { ok: true, skill: skills.installLibrary(d.libraryId, d.params ?? {}) }
        if (d.id) return { ok: true, skill: skills.update(d.id, { name: d.name || undefined, description: d.description, prompt: d.prompt, template: d.template, startUrl: d.startUrl, taskRules: d.taskRules, posture: d.posture as Posture | undefined }) }
        if (d.fromRunId) return { ok: true, skill: skills.saveFromRun(d.fromRunId, { name: d.name, description: d.description }) }
        return { ok: true, skill: skills.save({ name: d.name, description: d.description, prompt: d.prompt ?? '', startUrl: d.startUrl, taskRules: d.taskRules, posture: d.posture as Posture | undefined }) }
      } catch (e) {
        return mapErr(e)
      }
    },

    'skills.delete': async (p, ctx) => {
      if (ctx?.senderIsPanel !== true) return untrusted()
      const r = z.object({ id: z.string() }).strict().safeParse(p)
      if (!r.success) return invalid(r.error)
      skills.delete(r.data.id)
      return { ok: true }
    },

    'skills.run': async (p, ctx) => {
      if (ctx?.senderIsPanel !== true) return untrusted()
      const r = z
        .object({ id: z.string().optional(), libraryId: z.string().max(80).optional(), params: z.record(z.string().max(60), z.string().max(2000)).optional(), edited: z.array(z.string().max(60)).max(40).optional(), chatId: z.string().optional(), profileId: z.string().optional() })
        .strict()
        .safeParse(p)
      if (!r.success) return invalid(r.error)
      if (!r.data.id && !r.data.libraryId) return fail('invalid_payload', 'id or libraryId is required.')
      try {
        // ACCT4 (M1): the run belongs to the asking window's profile; a profile id in the payload may only repeat it
        const win = scopedProfile()
        if (win && r.data.profileId && r.data.profileId !== win) return fail('forbidden', 'This skill run belongs to another browser profile.')
        // K37-1 (review review, 24 Dec 2026): one worker per chat, the third way in. A skill started from a chat's message box carries that chat's id, and skills.run / runLibrary start a run of
        // their own there (runtime.startRun asks nobody). While something still works in that chat it is refused with the code a message there gets; nothing is started, and the form keeps what
        // was filled in (it only closes on ok). "The coding agent" is said only when it IS one. A skill started without a chat gets a chat of its own and is never refused.
        const inChat = r.data.chatId
        if (inChat) {
          const agent = deps.codingAgentIn?.(inChat) === true
          if (agent || deps.chatBusy?.(inChat) === true) return fail('acp_busy', `${agent ? 'The coding agent' : 'A task'} is still working in this chat. Wait for it to finish, or press Stop.`)
        }
        const opts = { chatId: r.data.chatId, profileId: win ?? r.data.profileId, ...(r.data.edited ? { edited: r.data.edited } : {}) }
        const out = r.data.libraryId ? await skills.runLibrary(r.data.libraryId, r.data.params ?? {}, opts) : await skills.run(r.data.id!, { ...opts, params: r.data.params })
        return { ok: true, ...out }
      } catch (e) {
        return mapErr(e)
      }
    },

    // ------------------------------------------------------------------------------------------- memory.*
    'memory.list': async () => ({
      ok: true,
      // SEC-REAL-2: the notes of the window's own profile (a note saved before notes had a profile is listed in all of them)
      memories: memory.list(await profileOfWindow()),
      proposals: memory.pendingProposals(),
      disabledChats: memory.disabledChats(),
      // A nudge, never an action: the panel offers "Tidy memories" when there are many notes or it has been a while.
      tidySuggested: memory.tidy.suggested(),
      ...(memory.tidy.current() ? { tidy: memory.tidy.current() } : {}),
    }),

    'memory.answer': async (p, ctx) => {
      if (ctx?.senderIsPanel !== true) return untrusted()
      const r = z.object({ id: z.string(), save: z.boolean(), text: z.string().max(1000).optional() }).strict().safeParse(p)
      if (!r.success) return invalid(r.error)
      try {
        const m = memory.answer(r.data)
        return { ok: true, ...(m ? { memory: m } : {}) }
      } catch (e) {
        return mapErr(e)
      }
    },

    'memory.delete': async (p, ctx) => {
      if (ctx?.senderIsPanel !== true) return untrusted()
      const r = z.object({ id: z.string() }).strict().safeParse(p)
      if (!r.success) return invalid(r.error)
      memory.delete(r.data.id)
      return { ok: true }
    },

    'memory.update': async (p, ctx) => {
      if (ctx?.senderIsPanel !== true) return untrusted()
      const r = z
        .union([
          z.object({ id: z.string(), text: z.string().max(1000).optional(), pinned: z.boolean().optional() }).strict(),
          z.object({ chatId: z.string(), disabled: z.boolean() }).strict(),
          z.object({ add: z.string().max(1000) }).strict(),
          // "Tidy memories": propose (merges duplicates, retires stale notes: nothing changes), apply the ticked lines, or drop it.
          z
            .object({
              tidy: z.discriminatedUnion('action', [
                z.object({ action: z.literal('propose') }).strict(),
                z.object({ action: z.literal('apply'), proposalId: z.string().max(80), accept: z.array(z.string().max(80)).max(100) }).strict(),
                z.object({ action: z.literal('discard') }).strict(),
              ]),
            })
            .strict(),
        ])
        .safeParse(p)
      if (!r.success) return invalid(r.error)
      try {
        const d = r.data as Record<string, unknown>
        if (d.tidy) {
          const t = d.tidy as { action: 'propose' | 'apply' | 'discard'; proposalId?: string; accept?: string[] }
          if (t.action === 'propose') return { ok: true, tidy: await memory.tidy.propose() }
          if (t.action === 'discard') {
            memory.tidy.discard()
            return { ok: true }
          }
          const res = memory.tidy.apply(t.proposalId ?? '', t.accept ?? [])
          return { ok: true, ...res, memories: memory.list(await profileOfWindow()) }
        }
        if (typeof d.chatId === 'string') {
          memory.setChatDisabled(d.chatId, d.disabled === true)
          return { ok: true, disabledChats: memory.disabledChats() }
        }
        if (typeof d.add === 'string') return { ok: true, memory: memory.add(d.add, await profileOfWindow()) }
        return { ok: true, memory: memory.update(d.id as string, { text: d.text as string | undefined, pinned: d.pinned as boolean | undefined }) }
      } catch (e) {
        return mapErr(e)
      }
    },
  }

  // ---- SEC-REAL-2 (round 2): schedules and skills belong to a browser profile ---------------------------------------------------------------------------------------------------
  // A schedule belongs to the profile that created it and runs there. A skill belongs to the profile it was saved in; one saved before skills had a profile belongs to the default profile.
  // The window's own profile decides what it lists and may change; another profile's item is "not found" (it does not confirm that it exists). The built-in gallery is shared.
  const gone = (what: string): IpcResult => fail('not_found', `No such ${what}.`)
  const scheduleVisible = async (id: string | undefined): Promise<boolean> => {
    const profile = await profileOfWindow()
    if (!profile || !id) return true
    const s = scheduler.get(id)
    return !s || s.profileId === profile
  }
  const skillVisible = async (id: string | undefined): Promise<boolean> => {
    const profile = await profileOfWindow()
    if (!profile || !id) return true
    const k = skills.get(id)
    return !k || skills.profileOf(k) === profile
  }
  const inner = handlers
  const scoped: typeof handlers = { ...inner }
  scoped['schedules.list'] = async (p, ctx) => {
    const res = (await inner['schedules.list']!(p, ctx)) as IpcResult & { schedules?: Array<{ id: string; profileId: string }>; missed?: Array<{ scheduleId: string }>; proposals?: Array<{ profileId: string }>; history?: unknown[] }
    const profile = await profileOfWindow()
    if (!profile || !res || (res as { ok?: boolean }).ok !== true) return res
    if (p && typeof p === 'object' && 'history' in p) {
      const id = String((p as { history?: { scheduleId?: string } }).history?.scheduleId ?? '')
      return (await scheduleVisible(id)) ? res : gone('schedule')
    }
    const mine = new Set((res.schedules ?? []).filter((s) => s.profileId === profile).map((s) => s.id))
    return { ...res, schedules: (res.schedules ?? []).filter((s) => mine.has(s.id)), missed: (res.missed ?? []).filter((m) => mine.has(m.scheduleId)), proposals: (res.proposals ?? []).filter((s) => s.profileId === profile) } as IpcResult
  }
  scoped['schedules.upsert'] = async (p, ctx) => {
    const q = (p && typeof p === 'object' ? p : {}) as { runNow?: string; enable?: { id?: string }; schedule?: { id?: string } }
    for (const id of [q.runNow, q.enable?.id, q.schedule?.id]) if (!(await scheduleVisible(id))) return gone('schedule')
    return inner['schedules.upsert']!(p, ctx)
  }
  scoped['schedules.delete'] = async (p, ctx) => ((await scheduleVisible((p as { id?: string } | undefined)?.id)) ? inner['schedules.delete']!(p, ctx) : gone('schedule'))
  scoped['schedules.answer'] = async (p, ctx) => {
    const q = (p && typeof p === 'object' ? p : {}) as { kind?: string; scheduleRunId?: string }
    if (q.kind === 'missed' || q.scheduleRunId) {
      const run = scheduler.missed().find((r) => r.id === q.scheduleRunId)
      if (run && !(await scheduleVisible(run.scheduleId))) return gone('missed run')
    }
    return inner['schedules.answer']!(p, ctx)
  }
  scoped['skills.list'] = async (p, ctx) => {
    const res = await inner['skills.list']!(p, ctx)
    const q = (p && typeof p === 'object' ? p : {}) as { library?: boolean; teach?: boolean; export?: string }
    if (q.export) return (await skillVisible(q.export)) ? res : gone('skill')
    const profile = await profileOfWindow()
    if (!profile || q.library || q.teach || !Array.isArray(res)) return res
    return (res as Array<{ id: string }>).filter((k) => { const s = skills.get(k.id); return !s || skills.profileOf(s) === profile })
  }
  scoped['skills.save'] = async (p, ctx) => {
    const id = (p as { id?: string } | undefined)?.id
    if (id && !(await skillVisible(id))) return gone('skill')
    const res = await inner['skills.save']!(p, ctx)
    const made = (res as { ok?: boolean; skill?: { id?: string } }).skill
    const profile = await profileOfWindow()
    if (profile && made?.id && (res as { ok?: boolean }).ok === true) {
      skills.tagProfile(made.id, profile)
      const stamped = skills.get(made.id)
      if (stamped) return { ...(res as object), skill: stamped } as unknown as IpcResult
    }
    return res
  }
  // what the person types into a note, a skill or a scheduled task is shown to the AI: a text that looks like a secret is refused with a plain sentence instead of being saved
  const refuseSecret = (...texts: Array<string | undefined>): IpcResult | undefined => {
    for (const t of texts) {
      const why = typeof t === 'string' ? deps.noteRefusal?.(t) : undefined
      if (why) return fail('secret', why)
    }
    return undefined
  }
  const saveSkill = scoped['skills.save']!
  scoped['skills.save'] = async (p, ctx) => {
    const q = (p && typeof p === 'object' ? p : {}) as { name?: string; description?: string; prompt?: string; template?: string }
    return refuseSecret(q.name, q.description, q.prompt, q.template) ?? saveSkill(p, ctx)
  }
  const saveSchedule = scoped['schedules.upsert']!
  scoped['schedules.upsert'] = async (p, ctx) => {
    const q = (p && typeof p === 'object' ? p : {}) as { schedule?: { title?: string; prompt?: string } }
    return refuseSecret(q.schedule?.title, q.schedule?.prompt) ?? saveSchedule(p, ctx)
  }
  const saveMemory = scoped['memory.update']!
  scoped['memory.update'] = async (p, ctx) => {
    const q = (p && typeof p === 'object' ? p : {}) as { add?: string; text?: string }
    return refuseSecret(q.add, q.text) ?? saveMemory(p, ctx)
  }
  scoped['skills.delete'] = async (p, ctx) => ((await skillVisible((p as { id?: string } | undefined)?.id)) ? inner['skills.delete']!(p, ctx) : gone('skill'))
  scoped['skills.run'] = async (p, ctx) => ((await skillVisible((p as { id?: string } | undefined)?.id)) ? inner['skills.run']!(p, ctx) : gone('skill'))

  return async (name, payload, ctx) => {
    const h = scoped[name]
    if (!h) return NOT_HANDLED
    try {
      return await h(payload, ctx)
    } catch (e) {
      return mapErr(e)
    }
  }
}
