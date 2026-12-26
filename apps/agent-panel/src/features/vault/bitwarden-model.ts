import { tr } from '../../ui/tr'
// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Passwords & cards > Bitwarden: what the panel may know about the person's own Bitwarden connection. The browser's main process drives
// the person's `bw` / `aac` CLI (desktop/agent/bitwarden-bridge.cjs); this panel only ever sees the connection state and masked metadata, never a login,
// a 2FA seed or the session key it sent in.

export type BitwardenState = 'no_cli' | 'unauthenticated' | 'locked' | 'unlocked' | 'error'

export interface CliFound {
  found: boolean
  version?: string
  needsNative?: boolean
}

export interface BitwardenStatus {
  cli: 'bw' | 'aac' | null
  state: BitwardenState
  bw: CliFound
  aac: CliFound
  aacConnected: boolean
  needsNative?: boolean
  hint?: string
  message?: string
}

export interface BitwardenCopyResult {
  origin: string
  usernameMasked: string
  hasTotp: boolean
}

export const BITWARDEN_PROMISE =
  tr("pn.vault.bitwardenmodel.aciraAsksWindowsHelloBefore")

export const BITWARDEN_SESSION_HELP =
  tr("pn.vault.bitwardenmodel.aciraNeverAsksForYour")

export const BITWARDEN_AAC_HELP =
  tr("pn.vault.bitwardenmodel.agentAccessEarlyPreviewNeeds")

/** The short setup guide shown when neither CLI is installed. */
export const BITWARDEN_SETUP_STEPS: readonly string[] = [
  tr("pn.vault.bitwardenmodel.installTheNativeBitwardenCli"),
  tr("pn.vault.bitwardenmodel.logInOnceInYour"),
  tr("pn.vault.bitwardenmodel.unlockItInYourOwn"),
  tr("pn.vault.bitwardenmodel.pasteTheKeyHereAnd"),
]

const STATES: readonly BitwardenState[] = ['no_cli', 'unauthenticated', 'locked', 'unlocked', 'error']
const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {})
const short = (value: unknown, max = 200): string | undefined => (typeof value === 'string' && value ? value.slice(0, max) : undefined)

function cliFound(value: unknown): CliFound {
  const input = record(value)
  const version = short(input.version, 40)
  return { found: input.found === true, ...(version ? { version } : {}), ...(input.needsNative === true ? { needsNative: true } : {}) }
}

/** A tolerant read of the `vault.bitwarden` status reply: anything unexpected reads as "not found", never as connected. */
export function normalizeBitwardenStatus(value: unknown): BitwardenStatus {
  const input = record(value)
  const state = STATES.includes(input.state as BitwardenState) ? (input.state as BitwardenState) : 'no_cli'
  const hint = short(input.hint)
  const message = short(input.message)
  return {
    cli: input.cli === 'bw' || input.cli === 'aac' ? input.cli : null,
    state,
    bw: cliFound(input.bw),
    aac: cliFound(input.aac),
    aacConnected: input.aacConnected === true,
    ...(input.needsNative === true ? { needsNative: true } : {}),
    ...(hint ? { hint } : {}),
    ...(message ? { message } : {}),
  }
}

export function normalizeCopyResult(value: unknown, fallbackOrigin: string): BitwardenCopyResult {
  const input = record(value)
  return { origin: short(input.origin, 300) ?? fallbackOrigin, usernameMasked: short(input.usernameMasked, 120) ?? '', hasTotp: input.hasTotp === true }
}

/** "example.com", "https://example.com/login?x=1" -> "https://example.com". Only web addresses without credentials. */
export function siteOrigin(input: string): string | undefined {
  const text = input.trim()
  if (!text || text.length > 2048 || /\s/.test(text)) return undefined
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`)
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || !url.hostname) return undefined
    return url.origin
  } catch {
    return undefined
  }
}

export interface StatusLine {
  cliText: string
  stateText: string
  connected: boolean
}

export function describeBitwarden(status: BitwardenStatus): StatusLine {
  const bwReady = status.bw.found && !status.bw.needsNative
  const aacReady = status.aac.found && !status.aac.needsNative
  let cliText = tr("pn.vault.bitwardenmodel.bitwardenCliNotFound")
  if (bwReady) cliText = tr("pn.vault.bitwardenmodel.bitwardenCliFound", { version: status.bw.version ? ` (${status.bw.version})` : '' })
  else if (aacReady) cliText = tr("pn.vault.bitwardenmodel.agentAccessCliFound", { version: status.aac.version ? ` (${status.aac.version})` : '' })
  else if (status.needsNative) cliText = tr("pn.vault.bitwardenmodel.onlyAnNpmScriptWas")
  const agent = status.cli === 'aac'
  const stateText: Record<BitwardenState, string> = {
    no_cli: tr("pn.integrations.AccountsGroup.notConnected"),
    unauthenticated: tr("pn.vault.bitwardenmodel.notLoggedInRunBw"),
    locked: agent ? tr("pn.vault.bitwardenmodel.notPairedYet") : tr("pn.vault.bitwardenmodel.lockedPasteASessionKey"),
    unlocked: agent ? tr("pn.vault.bitwardenmodel.connectedThroughAgentAccess") : tr("pn.vault.bitwardenmodel.connectedUnlocked"),
    error: status.message ?? tr("pn.vault.bitwardenmodel.bitwardenCouldNotBeReached"),
  }
  return { cliText, stateText: stateText[status.state], connected: status.state === 'unlocked' }
}
