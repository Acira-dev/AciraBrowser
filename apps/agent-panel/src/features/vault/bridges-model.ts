import { tr } from '../../ui/tr'
// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Passwords & cards > Connected password managers (the `vault.bridges` channel). The browser's main process drives the person's own password
// manager (1Password, Bitwarden, KeePassXC, Proton Pass, Dashlane, LastPass, Keeper). This panel only ever sees a manager's state, its setup guide and
// counts; a reply never carries a login, a code, a key or the session key this panel sent in. Anything unexpected reads as "not connected".
export { siteOrigin } from './bitwarden-model'

export type BridgeState = 'not_installed' | 'needs_login' | 'locked' | 'unlocked' | 'error'
export type ConnectNeeds = 'nothing' | 'session'

export interface SetupGuide {
  title: string
  install?: string
  steps: string[]
}

export interface BridgeCard {
  id: string
  name: string
  kind: 'cli' | 'native'
  connectNeeds: ConnectNeeds
  setupGuide: SetupGuide | null
  installed: boolean
  version?: string
  state: BridgeState
  connected: boolean
  /** Connected before the last restart (only the fact is kept, never a key): shown as "Connected, unlock to use". */
  remembered?: boolean
  message?: string
  note?: string
  /** Only on a `test` reply for a site: how many logins matched (a count, never the logins). */
  found?: number
}

export interface BridgeCopyResult {
  origin?: string
  usernameMasked?: string
  hasTotp: boolean
}

export const BRIDGES_PROMISE =
  tr("pn.vault.bridgesmodel.connectAPasswordManagerAnd")

/** NEW-A (honesty): every manager connection was built and tested against a stand-in, never yet against the real app. Said on every card until a real run per manager proves otherwise. */
export const BETA_SECTION_TEXT = tr("pn.vault.bridgesmodel.betaTheseConnectionsHaveBeen")
export const betaText = (card: Pick<BridgeCard, 'name'>): string => tr("pn.vault.bridgesmodel.betaNotYetTestedWith", { name: card.name })
/** LastPass has no Windows build of its command line tool: only a native lpass.exe (a Cygwin build) works, and almost nobody has one. */
export const LASTPASS_NATIVE_TEXT = tr("pn.vault.bridgesmodel.needsTheNativeLpassExe")

export const NEXT_STEP_TEXT = tr("pn.vault.bridgesmodel.afterYouConnectWindowsHello")
export const ONEPASSWORD_TEXT = tr("pn.vault.bridgesmodel.the1passwordAppMayAsk")
export const KEEPASSXC_TEXT = tr("pn.vault.bridgesmodel.keepassxcItselfAsksYouTo")
export const SESSION_TEXT = tr("pn.vault.bridgesmodel.pasteASessionKeyYou")
export const COPY_TEXT = tr("pn.vault.bridgesmodel.copyingAsksWindowsHelloNothing")

const STATES: readonly BridgeState[] = ['not_installed', 'needs_login', 'locked', 'unlocked', 'error']
const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {})
const text = (value: unknown, max: number): string | undefined => (typeof value === 'string' && value ? value.slice(0, max) : undefined)

function readGuide(value: unknown): SetupGuide | null {
  const input = record(value)
  const title = text(input.title, 200)
  if (!title) return null
  const install = text(input.install, 400)
  const steps = Array.isArray(input.steps) ? input.steps.filter((step): step is string => typeof step === 'string' && step.length > 0).slice(0, 12).map((step) => step.slice(0, 800)) : []
  return { title, ...(install ? { install } : {}), steps }
}

/** One manager from a `list` entry or from a connect / disconnect / test reply. Undefined when it has no usable id. */
export function normalizeBridgeCard(value: unknown): BridgeCard | undefined {
  const input = record(value)
  const id = typeof input.id === 'string' && /^[a-z0-9_-]{1,40}$/i.test(input.id) ? input.id : undefined
  if (!id) return undefined
  const installed = input.installed === true
  const state = STATES.includes(input.state as BridgeState) ? (input.state as BridgeState) : installed ? 'error' : 'not_installed'
  const version = text(input.version, 40)
  const message = text(input.message, 200)
  const note = text(input.note, 200)
  return {
    id,
    name: text(input.name, 60) ?? id,
    kind: input.kind === 'native' ? 'native' : 'cli',
    connectNeeds: input.connectNeeds === 'session' ? 'session' : 'nothing',
    setupGuide: readGuide(input.setupGuide),
    installed,
    ...(version ? { version } : {}),
    state,
    connected: input.connected === true && installed,
    ...(input.remembered === true ? { remembered: true } : {}),
    ...(message ? { message } : {}),
    ...(note ? { note } : {}),
    ...(typeof input.found === 'number' && Number.isFinite(input.found) && input.found >= 0 ? { found: Math.min(Math.floor(input.found), 25) } : {}),
  }
}

export function normalizeBridgeList(value: unknown): BridgeCard[] {
  const list = record(value).bridges
  if (!Array.isArray(list)) return []
  const seen = new Set<string>()
  const cards: BridgeCard[] = []
  for (const entry of list.slice(0, 20)) {
    const card = normalizeBridgeCard(entry)
    if (card && !seen.has(card.id)) {
      seen.add(card.id)
      cards.push(card)
    }
  }
  return cards
}

/** A connect / disconnect / test reply is that manager's fresh status: what it leaves out (name, guide, version) is kept from the list; state and messages never are. */
export function applyReply(previous: BridgeCard, reply: unknown): BridgeCard {
  const base = { id: previous.id, name: previous.name, kind: previous.kind, connectNeeds: previous.connectNeeds, setupGuide: previous.setupGuide, installed: previous.installed, version: previous.version }
  return normalizeBridgeCard({ ...base, ...record(reply), id: previous.id }) ?? previous
}

export function normalizeBridgeCopy(value: unknown): BridgeCopyResult {
  const input = record(value)
  const origin = text(input.origin, 300)
  const usernameMasked = text(input.usernameMasked, 120)
  return { ...(origin ? { origin } : {}), ...(usernameMasked ? { usernameMasked } : {}), hasTotp: input.hasTotp === true }
}

export type Tone = 'on' | 'warn' | 'bad' | 'off'

export interface Badge {
  label: string
  tone: Tone
}

export function badgeFor(card: BridgeCard): Badge {
  if (card.state === 'error') return { label: tr("error.tech.error"), tone: 'bad' }
  if (card.state === 'not_installed' || !card.installed) return { label: tr("setup.vpn.line.notInstalled"), tone: 'off' }
  if (card.connected) return { label: tr("tor.phase.connected"), tone: 'on' }
  // Connected before the last restart: nothing secret was kept, so it needs its unlock (a key, or the app's own prompt) once more.
  if (card.remembered) return { label: tr("pn.vault.bridgesmodel.connectedUnlockToUse"), tone: 'warn' }
  if (card.state === 'needs_login') return { label: tr("pn.vault.bridgesmodel.signInNeeded"), tone: 'warn' }
  if (card.state === 'locked') return { label: tr("workspaces.lockedShort"), tone: 'warn' }
  return { label: tr("pn.integrations.AccountsGroup.notConnected"), tone: 'off' }
}

/** The setup guide carries the sign-in steps too, so it is shown until the manager is connected (and it is the only way when it is not installed). */
export function showsGuide(card: BridgeCard): boolean {
  return Boolean(card.setupGuide) && !card.connected
}

export function guideOpenByDefault(card: BridgeCard): boolean {
  return card.state === 'not_installed' || card.state === 'needs_login' || !card.installed
}

/** Connect controls: any installed manager that is not connected yet (a sign-in state may be stale, so Connect stays available). */
export function canConnect(card: BridgeCard): boolean {
  return card.installed && !card.connected && card.state !== 'not_installed'
}

export function foundText(count: number): string {
  return count === 0 ? tr("pn.vault.bridgesmodel.noLoginWasFoundFor") : tr("pn.vault.bridgesmodel.foundForThatSite", { count })
}
