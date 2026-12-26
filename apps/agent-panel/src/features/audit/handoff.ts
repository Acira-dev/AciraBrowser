// SPDX-License-Identifier: AGPL-3.0-only
// Hand-offs between the Audit log, the Backtest page and the rule editor. They are different Settings pages (and the Rules page's block is on yet another), so a request travels in the one
// setting every surface shares, the same way Activity's "See in Activity" does: written by the page that asks, read once by the page that opens, and forgotten after a moment.
//   "Backtest this session" (Audit log)     -> {runIds}                       the Backtest page opens with those sessions picked, at step 2
//   "See the full backtest" (rule effect)   -> {draft: {rules: [...]}}        the Backtest page opens with this draft loaded and runs it on the latest sessions
//   "See in Audit log" (Activity's detail)  -> {runId, seq?}                  the Audit log opens that session
import { ipc } from '../../ipc/client'
import { openSettings } from '../../state/app'

export const BACKTEST_FOCUS_KEY = 'backtestFocus'
export const AUDIT_FOCUS_KEY = 'auditFocus'
/** A request older than this was not meant for the page that finds it. */
const FRESH_MS = 2 * 60_000

export interface DraftRuleOp { op: 'add' | 'edit' | 'remove'; id?: string; rule?: Record<string, unknown> }
export interface BacktestDraft { rules?: DraftRuleOp[]; posture?: 'read_only' | 'ask_first' | 'skip_confirmations' }
export interface BacktestFocus { runIds?: string[]; draft?: BacktestDraft }

async function put(key: string, value: unknown): Promise<void> {
  try {
    await ipc().invoke('settings.set', { key, value: { ...(value as object), at: Date.now() } })
  } catch {
    /* the page still opens, with nothing picked */
  }
}

async function take<T>(key: string): Promise<T | undefined> {
  try {
    const v = await ipc().invoke<(T & { at?: unknown }) | null | undefined>('settings.get', { key })
    if (!v || typeof v !== 'object') return undefined
    await ipc().invoke('settings.set', { key, value: null }).catch(() => undefined)
    return typeof v.at === 'number' && Date.now() - v.at <= FRESH_MS ? v : undefined
  } catch {
    return undefined
  }
}

export async function openBacktest(focus: BacktestFocus = {}): Promise<void> {
  await put(BACKTEST_FOCUS_KEY, { ...(focus.runIds?.length ? { runIds: focus.runIds.slice(0, 20).map((x) => String(x).slice(0, 200)) } : {}), ...(focus.draft ? { draft: focus.draft } : {}) })
  openSettings('backtest')
}
export const takeBacktestFocus = (): Promise<BacktestFocus | undefined> => take<BacktestFocus>(BACKTEST_FOCUS_KEY)

export async function openAuditSession(runId: string): Promise<void> {
  await put(AUDIT_FOCUS_KEY, { runId: String(runId).slice(0, 200) })
  openSettings('auditlog')
}
/** The "…" menu's Audit log row: the Sessions list opens already filtered to this chat (the person clears it with the Chat chip or "Clear filters"). */
export async function openAuditChat(chatId: string): Promise<void> {
  await put(AUDIT_FOCUS_KEY, { chatId: String(chatId).slice(0, 200) })
  openSettings('auditlog')
}
/** R101 W-REC: "Review and delete recordings" (Privacy & recording) opens the Audit log on its Recordings view. */
export async function openAuditRecordings(): Promise<void> {
  await put(AUDIT_FOCUS_KEY, { view: 'recordings' })
  openSettings('auditlog')
}
export interface AuditFocus { runId?: string; chatId?: string; view?: 'recordings' }
export async function takeAuditFocus(): Promise<AuditFocus | undefined> {
  const v = await take<{ runId?: unknown; chatId?: unknown; view?: unknown }>(AUDIT_FOCUS_KEY)
  if (!v) return undefined
  return { ...(typeof v.runId === 'string' && v.runId ? { runId: v.runId } : {}), ...(typeof v.chatId === 'string' && v.chatId ? { chatId: v.chatId } : {}), ...(v.view === 'recordings' ? { view: 'recordings' as const } : {}) }
}
