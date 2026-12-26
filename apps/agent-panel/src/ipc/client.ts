// SPDX-License-Identifier: AGPL-3.0-only
// Typed client over window.aciraAgent. The panel never imports runtime code from agent-core, so the channel
// names are mirrored here (a unit test compares them with contracts.ts).
import type { IpcInvokeName } from '@contracts'
import type { RunEvent } from '@contracts'
import type { AciraAgentBridge, ChunkEnvelope } from './types'

import { tr } from '../ui/tr'
export const IPC_PREFIX = 'acira-agent:'

// BEGIN GENERATED INVOKE_NAMES (scripts/sync-agent-channels.cjs rewrites everything between these markers from IPC_INVOKE in packages/agent-core/src/contracts.ts at every build start: do not edit by hand)
export const INVOKE_NAMES: readonly IpcInvokeName[] = [
  'send', 'stop', 'stopAll', 'approval.answer', 'card.apply', 'card.edit',
  'card.discuss', 'card.discard', 'plan.get', 'plan.apply', 'rules.list', 'rules.upsert',
  'rules.delete', 'rules.revisions', 'rules.revert', 'rules.backtest', 'rules.draftFromWords', 'rules.explain',
  'rules.sensitive', 'learned.list', 'learned.forget', 'learned.forgetAll', 'learned.setEnabled', 'siteContent.list',
  'siteContent.revoke', 'providers.list', 'providers.save', 'providers.test', 'providers.remove', 'providers.detectLocal',
  'providers.models', 'providers.prepare', 'providers.presets', 'providers.catalog', 'chats.list', 'chats.get',
  'chats.delete', 'chats.rename', 'chats.fork', 'chats.setCare', 'chats.failureSeen', 'chats.search',
  'chats.deleteAll', 'replay.get', 'replay.unlock', 'replay.lock', 'replay.protectedStatus', 'replay.protectedFrame',
  'audit.export', 'activity.list', 'activity.get', 'activity.export', 'audit.sessions', 'audit.steps',
  'enterprise.status', 'enterprise.set', 'enterprise.pause', 'enterprise.resume', 'recordings.list', 'recordings.usage',
  'recordings.delete', 'recordings.deleteAll', 'grants.list', 'grants.answer', 'grants.revoke', 'quarantine.details',
  'quarantine.makeRule', 'takeover.handback', 'takeover.hold', 'takeover.start', 'tabs.list', 'tabs.activate',
  'quarantine.allowOnce', 'mcp.status', 'mcp.toggle', 'mcp.pair', 'mcp.revoke', 'mcp.connect',
  'mcp.leaseAnswer', 'connectors.list', 'connectors.add', 'connectors.remove', 'connectors.toggle', 'connectors.directory',
  'connectors.directory.entry', 'connectors.directory.add', 'connectors.directory.settings', 'schedules.list', 'schedules.upsert', 'schedules.delete',
  'schedules.answer', 'skills.list', 'skills.save', 'skills.delete', 'skills.run', 'memory.list',
  'memory.answer', 'memory.delete', 'memory.update', 'vault.meta', 'vault.totp', 'vault.bitwarden',
  'vault.bridges', 'vault.item', 'import.sources', 'import.run', 'import.csv', 'import.hub',
  'phone.status', 'phone.pair', 'phone.revoke', 'settings.get', 'settings.set', 'safety.report',
  'elements.pick', 'account.state', 'account.signIn', 'account.cancelSignIn', 'account.signOut', 'account.refresh',
  'account.upgrade', 'account.portal', 'subscriptions.list', 'subscriptions.signIn', 'subscriptions.paste', 'subscriptions.cancel',
  'subscriptions.signOut', 'subscriptions.details', 'integrations.list', 'integrations.platform', 'integrations.account', 'integrations.channel',
  'integrations.registry', 'integrations.share', 'acp.status', 'acp.select', 'acp.setup', 'providers.detectAll',
  'providers.useEnvKey', 'usage.get', 'guard.link',
]
// END GENERATED INVOKE_NAMES

/** Channels F routes that are not in contracts.ts IPC_INVOKE: the shell (panel.cjs / agent-main.cjs: `shell.expand` takes a bare
 *  boolean), `panel.*`, link opening and the recordings controls of Privacy & recording. */
export const EXTRA_INVOKE_NAMES = [
  'shell.info', 'shell.expand', 'shell.close', 'open-link',
  'panel.ready', 'panel.expand', 'panel.close',
  // NG-3: the global Ask Acira shortcut's on/off switch (desktop/agent/quick-ask-control.cjs)
  'quickask.get', 'quickask.set',
  // F's shell channels: Save as CSV, the finished-task notification, Export diagnostics.
  'files.saveAs', 'shell.notify', 'diagnostics.preview', 'diagnostics.export',
  // D2: the file card in the chat (a generated Word / Excel / PowerPoint / PDF / CSV file): open it, show it in its folder (desktop/agent/documents.cjs).
  'files.open', 'files.reveal', 'files.folder', 'files.chooseFolder',
  // Acira Cloud account extras and in-app feedback (builder P2, answered by desktop/agent/cloud-shell.cjs): sign in with the e-mailed code, Restore purchase,
  // accept the Terms, delete / export my data, what the build offers and links, Send feedback, the opt-in crash-report switch.
  'account.info', 'account.verifyCode', 'account.focusSignInTab', 'account.focusCheckout', 'account.cancelCheckout', 'account.buyer', 'account.restore', 'account.insiderLink', 'account.acceptTerms', 'account.delete', 'account.export', 'feedback.send', 'feedback.settings',
  // Settings > About (F, desktop/agent/about.cjs): version, licence, notices, source and legal links; open a licence / notices / source-offer file that ships with the app.
  'about.info', 'about.openLegal',
] as const
export type ExtraInvokeName = (typeof EXTRA_INVOKE_NAMES)[number]

export const PUSH = {
  chunk: 'acira-agent:chunk',
  event: 'acira-agent:event',
  /** Shell messages from panel.cjs (F). */
  shell: 'acira-agent:shell',
} as const

/** The page the person is on. `selection`: text they have selected on it (the shell caps it), pushed with the context. */
export interface PageContext { url: string; title: string; tabId: string | null; selection?: string }

export type ShellPush =
  | { type: 'expanded'; value: boolean }
  | { type: 'account' } // ACCT4: this profile's account changed; read it again
  | { type: 'guard-link'; away: boolean } // CARD1: Acira's safety server went away / came back (state only: no address, no error text)
  | { type: 'surface'; value: 'side' | 'page' | 'settings'; chatId?: string | null; section?: string | null; title?: string; lede?: string; anchor?: string; from?: 'box' }
  | { type: 'split'; value: boolean }
  | { type: 'bottom-clear'; value: number }
  | { type: 'lightbox-closed' }
  | { type: 'visibility'; open: boolean }
  /** R101 W8: a chat was renamed, pinned, deleted or forked from the browser's own doors (the sidebar's Chats section, the toolbar menu): read the lists and marks again; `deleted` chats leave at once. */
  | { type: 'chats-changed'; deleted?: string[] }
  | { type: 'open-chat'; chatId?: string; runId?: string; /** R101 W8: open that run's replay (the chat row menu's "Watch replay" from the browser's own doors) */ replay?: boolean; /** R101 UI-14: what the New Tab box's controls row started this chat with, adopted as the chat's own choice (the panel's composer then shows it) */ posture?: string; providerId?: string; model?: string; effort?: string }
  /** UX pass FA (U1-03): the side panel opens on a tab it was never bound to: a clean conversation about that page, never the chat of another surface or another time. */
  | { type: 'new-chat'; force?: boolean }
  | { type: 'appearance'; value: string; settings?: import('../ui/tokens').AppearanceSettings }
  | { type: 'context'; value: PageContext }
  | { type: 'focus-composer' }
  | { type: 'page-colour'; value: string | null } // a small still picture of the page beside the panel (desktop/agent/page-colour.cjs), or none
  | { type: 'enterprise' }
  /** FOLLOW2: a tab the agent holds committed a new address (or settled a title): the panel's tab list and the working tab's line follow at once. */
  | { type: 'tab-address'; tabId: string; url: string; title?: string }
  | { type: 'target'; target: unknown }
  | { type: 'profile'; value: string }
  /** R101: an AI sign-in finished, failed or was cancelled, or an AI was signed out (maybe started on another surface, such as first-run setup): every list and the model chip read the one store again. */
  | { type: 'connections'; id?: string; status?: 'connected' | 'failed' | 'cancelled' | 'signed-out' }
  | { type: 'draft'; text: string; reason?: string; posture?: string }
  | { type: 'handoff-landed' } /* R101 W-GLIDE: the browser's hand-off layer is gone (main sends it in the tick that cuts it): the plate's field and the message's fill are drawn now */

export interface ShellInfo { appearance?: string; appearanceSettings?: import('../ui/tokens').AppearanceSettings; context?: PageContext; expanded?: boolean; surface?: 'side' | 'page' | 'settings'; surfaceSection?: string; open?: boolean; echo?: boolean; version?: string; profileId?: string }

export class IpcError extends Error {
  code?: string
  constructor(message: string, code?: string) {
    super(message)
    this.name = 'IpcError'
    this.code = code
  }
}

function toIpcError(e: unknown): IpcError {
  const raw = e instanceof Error ? e.message : String(e)
  // Electron wraps handler errors: "Error invoking remote method 'x': Error: APPROVAL_STALE: message"
  const cleaned = raw.replace(/^Error invoking remote method '[^']*': (Error: )?/, '')
  const m = /^([A-Z][A-Z0-9_]{2,}):\s*(.*)$/s.exec(cleaned)
  if (m) return new IpcError(m[2] || m[1]!, m[1])
  // FLOW1: a task start the decision server refused carries its typed reason (`guard_none_left: <sentence>`, compose.ts `send`): the code is kept on the error AND stays in front of the sentence, so the card is chosen by the
  // code (chat/ChatError.tsx guardReasonOf) and the sentence is only the fallback for a core that does not name one
  const g = /^(guard_[a-z][a-z0-9_]*):\s/.exec(cleaned)
  return g ? new IpcError(cleaned, g[1]) : new IpcError(cleaned)
}

type Observer = (name: string, payload: unknown, result?: unknown) => void
const observers = new Set<Observer>()
/** Notified after every successful invoke (the shell uses it to learn which card the person answered). */
export function observeInvokes(fn: Observer): () => void {
  observers.add(fn)
  return () => observers.delete(fn)
}

export interface IpcClient {
  readonly available: boolean
  invoke<T = unknown>(name: IpcInvokeName | ExtraInvokeName, payload?: unknown): Promise<T>
  onChunk(cb: (e: ChunkEnvelope) => void): () => void
  onEvent(cb: (e: RunEvent) => void): () => void
  onShell(cb: (e: ShellPush) => void): () => void
}

function subscribe(bridge: AciraAgentBridge, channel: string, cb: (p: any) => void): () => void {
  const off = bridge.on(channel, cb)
  return typeof off === 'function' ? off : () => undefined
}

/**
 * A view made ahead of the press (the pointer rested on the chat's button, desktop/agent/panel.cjs warm) is loaded and waits, never shown. Until this page has been on screen once it
 * asks for nothing that reaches the person's AI or their account: these few calls wait for the first showing and then go exactly as before (measured 25 Dec 2026: the model list was
 * asked of the AI 0.1 s after the page loaded, and what the AI offers per model right after it). A page that is on screen when it asks waits for nothing, and once it has been shown it
 * never waits again, hidden or not.
 */
export const WAITS_FOR_FIRST_SHOWING: ReadonlySet<string> = new Set(['providers.models', 'providers.prepare', 'account.refresh'])
type Seen = Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>
/** Resolves when `doc` is on screen (at once when it already is, or where there is no document). */
export function firstShowing(doc: Seen | undefined = typeof document === 'undefined' ? undefined : document): Promise<void> {
  if (!doc || doc.visibilityState !== 'hidden') return Promise.resolve()
  return new Promise<void>(done => {
    const see = (): void => { if (doc.visibilityState !== 'hidden') { doc.removeEventListener('visibilitychange', see); done() } }
    doc.addEventListener('visibilitychange', see)
  })
}
let shownOnce: Promise<void> | undefined
/** This page's first showing, once and for all: at once when it has been on screen before or is now; a later hide never makes anything wait again. */
export function seenOnce(): Promise<void> { return (shownOnce ??= firstShowing()) }

export function createIpcClient(bridge: AciraAgentBridge | undefined): IpcClient {
  return {
    available: !!bridge,
    async invoke<T>(name: string, payload?: unknown): Promise<T> {
      if (!bridge) throw new IpcError(tr("pn.ipc.client.theAgentIsNotAvailable"), 'NO_BRIDGE')
      if (WAITS_FOR_FIRST_SHOWING.has(name)) await seenOnce()
      try {
        const result = (await bridge.invoke(IPC_PREFIX + name, payload)) as T
        for (const fn of [...observers]) { try { fn(name, payload, result) } catch { /* observers must not break calls */ } }
        return result
      } catch (e) {
        throw toIpcError(e)
      }
    },
    onChunk: cb => (bridge ? subscribe(bridge, PUSH.chunk, cb) : () => undefined),
    onEvent: cb => (bridge ? subscribe(bridge, PUSH.event, cb) : () => undefined),
    onShell: cb => (bridge ? subscribe(bridge, PUSH.shell, cb) : () => undefined),
  }
}

let singleton: IpcClient | undefined

/** The process-wide client. Resolved lazily so dev mode can install the mock bridge first. */
export function ipc(): IpcClient {
  if (!singleton) singleton = createIpcClient(typeof window === 'undefined' ? undefined : window.aciraAgent)
  return singleton
}

/** Test hook. Missing members default to no-ops so a test only declares what it uses. */
export type IpcClientLike = Pick<IpcClient, 'invoke'> & Partial<Omit<IpcClient, 'invoke'>>

export function setIpcForTests(c: IpcClientLike | undefined): void {
  singleton = c && {
    available: c.available ?? true,
    invoke: c.invoke,
    onChunk: c.onChunk ?? (() => () => undefined),
    onEvent: c.onEvent ?? (() => () => undefined),
    onShell: c.onShell ?? (() => () => undefined),
  }
}
