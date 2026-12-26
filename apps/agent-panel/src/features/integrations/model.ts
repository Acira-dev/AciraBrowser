// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Integrations (builder I3): shapes of the `integrations.*` answers (packages/agent-core/src/mcp/integrations) and the few pure helpers
// the screens use. No secret ever comes back from main: tokens, keys and addresses are written once and only their presence is shown.
import type { ConnectorView } from '../connectors/model'

import { tr } from '../../ui/tr'
export type PlatformId = 'klavis' | 'pipedream' | 'composio' | 'zapier'
export type PlatformMode = 'managed' | 'own_key'

export interface PlatformApp {
  key: string
  name: string
  description?: string
  connected: boolean
  waiting?: boolean
}

export interface PlatformField {
  key: string
  label: string
  secret: boolean
  placeholder?: string
}

export interface PlatformView {
  id: PlatformId
  name: string
  tagline: string
  scale: string
  helpUrl: string
  managed: { available: boolean; reason?: 'sign_in' | 'not_configured' | 'cloud_off' }
  ownKey: { supported: boolean; fields: PlatformField[] }
  connected: boolean
  mode?: PlatformMode
  apps: PlatformApp[]
  connectors: ConnectorView[]
  secretsInMemoryOnly: boolean
  catalogId?: string
  note?: string
}

export interface AccountService {
  id: string
  name: string
  note?: string
  enabled: boolean
}

export interface AccountView {
  provider: 'google' | 'microsoft'
  name: string
  configured: boolean
  clientSource: 'app' | 'person' | 'none'
  services: AccountService[]
  connected: boolean
  state: 'idle' | 'authorizing' | 'signed_in' | 'needs_reauth'
  email?: string
  trustReads: boolean
  error?: string
  tools: Array<{ name: string; title: string; effect: 'read' | 'write'; notifies: boolean }>
  secretsInMemoryOnly: boolean
  ownClientHelp: { redirect: string; where: string }
}

export type ChannelPlatform = 'telegram' | 'slack' | 'discord'

export interface ChannelView {
  platform: ChannelPlatform
  name: string
  connected: boolean
  botName?: string
  paired?: { name?: string; since: number }
  pairing?: { expiresAt: number }
  state: 'not_connected' | 'not_paired' | 'pairing' | 'off' | 'on'
  activeUntil?: number | 'until_off'
  problem?: string
  options: { screenshots: boolean }
  secretsInMemoryOnly: boolean
  setup: string[]
  note: string
}

/** Acira's per-person DAILY allowance for managed connectors is used up (present only until it resets). `message` is the sentence to show. */
export interface DailyLimitView {
  plan: 'free' | 'pro' | 'team' | string
  limit: number
  /** Seconds left when main answered. */
  retryAfterSec: number
  message: string
  /** Free plan: Upgrade would give more. */
  upgrade: boolean
}

export interface Overview {
  platforms: PlatformView[]
  accounts: AccountView[]
  channels: ChannelView[]
  cloud: { configured: boolean; signedIn: boolean; limit?: DailyLimitView }
}

export interface RegistryEntry {
  id: string
  name: string
  description: string
  version?: string
  url: string
  host: string
  headers: Array<{ name: string; description: string; required: boolean; secret: boolean }>
  repository?: string
}

export const MANAGED_REASON: Record<NonNullable<PlatformView['managed']['reason']>, string> = {
  sign_in: tr("pn.integrations.model.signInToYourAcira"),
  not_configured: tr("pn.integrations.model.notSwitchedOnAtAcira"),
  cloud_off: tr("pn.integrations.model.aciraSOwnSignIn"),
}

export const WINDOW_CHOICES: Array<{ hours: 0 | 1 | 8 | 24; label: string }> = [
  { hours: 1, label: tr("pn.accounts.model.1Hour") },
  { hours: 8, label: tr("pn.integrations.model.8Hours") },
  { hours: 24, label: tr("pn.accounts.model.24Hours") },
  { hours: 0, label: tr("pn.integrations.model.untilITurnItOff") },
]

export function normalizeOverview(raw: unknown): Overview | undefined {
  const o = raw && typeof raw === 'object' ? (raw as Partial<Overview>) : undefined
  if (!o || !Array.isArray(o.platforms) || !Array.isArray(o.accounts) || !Array.isArray(o.channels)) return undefined
  return { platforms: o.platforms, accounts: o.accounts, channels: o.channels, cloud: o.cloud ?? { configured: false, signedIn: false } }
}

export const stateText: Record<ChannelView['state'], string> = {
  not_connected: tr("pn.integrations.AccountsGroup.notConnected"),
  not_paired: tr("pn.integrations.model.connectedNotPaired"),
  pairing: tr("pn.integrations.model.waitingForTheCode"),
  off: tr("pn.integrations.model.pairedRemoteControlIsOff"),
  on: tr("pn.integrations.model.remoteControlIsOn"),
}
