// SPDX-License-Identifier: AGPL-3.0-only
// Stream G: Connect an agent. Pure helpers and the shapes of `mcp.*` answers (see packages/agent-core/src/mcp/ipc.ts).
// No secret ever reaches this module except the one-time token in an `mcp.pair` answer, which is only used to build
// a snippet for the clipboard.

import { ipc } from '../../ipc/client'

import { tr } from '../../ui/tr'
import { agoWords, clockWords } from '../../ui/units'
import { notNowWords } from '../schedules/notNow'
export type HarnessState = 'not_found' | 'not_connected' | 'connected' | 'stale'

export interface HarnessRow {
  harness: string
  name: string
  file: string
  detected: boolean
  state: HarnessState
  /** `bridge`: the agent launches the Acira bridge program (no address or token in its config). */
  kind?: 'http' | 'bridge'
  /** Present for agents that read a skill / instructions file: is Acira's installed there? */
  skill?: SkillRow
}

export type SkillState = 'not_installed' | 'installed' | 'outdated' | 'foreign'

export interface SkillRow {
  state: SkillState
  kind: 'skill' | 'instructions'
  file: string
  detected?: boolean
}

export interface SkillPlanView {
  harness: string
  name: string
  kind: 'skill' | 'instructions'
  file: string
  fileExists: boolean
  state: SkillState
  /** The exact text that will be written. */
  text: string
  restartHint: string
  blocked?: string
  disclosure: string
}

export interface PairingView {
  id: string
  client: string
  createdAt: number
  lastUsedAt?: number
  revokedAt?: number
}

export interface SessionView {
  sessionId: string
  pairingId: string
  client: string
  runId?: string
  chatId?: string
  createdAt: number
  lastActivityAt: number
  stopped: boolean
}

export interface LeaseView {
  id: string
  pairingId: string
  client: string
  origins: string[]
  allowActions: boolean
  expiresAt: number
  /** R101 W-ACP: "any site it asks for, ask me each time" */
  askPerSite?: boolean
}

export interface PendingLeaseView {
  requestId: string
  pairingId: string
  client: string
  runId: string
  chatId: string
  origins: string[]
  allowActions: boolean
}

export interface McpStatusView {
  enabled: boolean
  running: boolean
  port?: number
  endpoint?: string
  /** MCP4: where the app wrote its discovery file (a non-main profile writes inside its own folder) */
  discoveryFile?: string
  pairings: PairingView[]
  sessions: SessionView[]
  leases: LeaseView[]
  pendingLeases: PendingLeaseView[]
  harnesses: HarnessRow[]
}

export const EMPTY_STATUS: McpStatusView = { enabled: false, running: false, pairings: [], sessions: [], leases: [], pendingLeases: [], harnesses: [] }

const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : [])

export function normalizeStatus(raw: unknown): McpStatusView {
  if (!raw || typeof raw !== 'object') return EMPTY_STATUS
  const r = raw as Record<string, unknown>
  return {
    enabled: r.enabled === true,
    running: r.running === true,
    ...(typeof r.port === 'number' ? { port: r.port } : {}),
    ...(typeof r.endpoint === 'string' ? { endpoint: r.endpoint } : {}),
    ...(typeof r.discoveryFile === 'string' ? { discoveryFile: r.discoveryFile } : {}),
    pairings: arr<PairingView>(r.pairings),
    sessions: arr<SessionView>(r.sessions),
    leases: arr<LeaseView>(r.leases),
    pendingLeases: arr<PendingLeaseView>(r.pendingLeases),
    harnesses: arr<HarnessRow>(r.harnesses),
  }
}

export interface ConnectPlanView {
  harness: string
  name: string
  file: string
  fileExists: boolean
  entryText: string
  existingEntry: boolean
  rewritesFormatting: boolean
  blocked?: string
  restartHint: string
  disclosure: string
  kind?: 'http' | 'bridge'
  /** After the person confirms, Acira may update ONLY this entry's address if its port changes later. */
  keepsAddressCurrent?: boolean
  /** What Acira could not verify about this agent, or a detail worth knowing before confirming. */
  note?: string
}

export const STATE_TEXT: Record<HarnessState, string> = {
  connected: tr("pn.chat.ChatView.connected"),
  not_connected: tr("pn.integrations.AccountsGroup.notConnected"),
  stale: tr("pn.agents.model.needsReconnectingTheAccessToken"),
  not_found: tr("connect.local.notFound"),
}

export const DURATIONS: ReadonlyArray<{ min: number; label: string }> = [
  { min: 15, label: tr("sidepanel.keep15") },
  { min: 30, label: tr("pn.agents.model.30Minutes") },
  { min: 60, label: tr("pn.accounts.model.1Hour") },
  { min: 120, label: tr("pn.agents.model.2Hours") },
  { min: 240, label: tr("pn.agents.model.4Hours") },
]

/** "shop.test" for display; the full origin stays in the value. */
export function siteName(origin: string): string {
  try {
    const u = new URL(origin.replace('://*.', '://wildcard.'))
    const host = origin.includes('://*.') ? `*.${u.host.replace(/^wildcard\./, '')}` : u.host
    return host
  } catch {
    return origin
  }
}

export function isLocalOrigin(origin: string): boolean {
  try {
    const h = new URL(origin).hostname
    return h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) || h === '[::1]'
  } catch {
    return false
  }
}

/** "29 min left", "1 hr 5 min left", "Expired". */
export function timeLeft(expiresAt: number, now: number): string {
  const ms = expiresAt - now
  if (ms <= 0) return tr("pn.run.labels.expired")
  return tr("update.timeLeft", { time: clockWords(Math.ceil(ms / 60_000)) })
}

export function ago(at: number | undefined, now: number): string {
  return at ? agoWords(Math.max(0, now - at)) : tr("rs.timeAgo.never")
}

/** One IPC call that never throws: `{ok:false}` carries the plain-words reason. */
export async function call<T extends Record<string, unknown> = Record<string, unknown>>(name: Parameters<ReturnType<typeof ipc>['invoke']>[0], payload?: unknown): Promise<({ ok: true } & T) | { ok: false; code: string; message: string; /** Set on a plan-limit failure (`code: 'plan_limit'`): which limit, its cap, and whether Upgrade fixes it. */ limit?: string; max?: number; upgrade?: boolean }> {
  try {
    const out = (await ipc().invoke(name, payload)) as Record<string, unknown> | undefined
    if (out && typeof out === 'object' && out.ok === false) {
      return {
        ok: false, code: String(out.code ?? 'error'), message: out.code === 'could_not_start' ? notNowWords(out.why, out.reason) /* RULED 25 Dec 2026 (review round, finding 5) */ : String(out.message ?? tr("pn.agents.model.thatDidNotWork")),
        ...(typeof out.limit === 'string' ? { limit: out.limit } : {}), ...(typeof out.max === 'number' ? { max: out.max } : {}), ...(out.upgrade === true ? { upgrade: true } : {}),
      }
    }
    return { ok: true, ...(out ?? {}) } as { ok: true } & T
  } catch (e) {
    return { ok: false, code: 'ipc', message: e instanceof Error && e.message ? e.message : tr("pn.agents.model.theAgentIsNotAvailable") }
  }
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}
