// SPDX-License-Identifier: AGPL-3.0-only
// LIMUI1: the one note above the message box when either limit is 90 % used (Acira credits, or the AI's own tightest plan limit). Never before that, never a stream: ONE note at a time, each window at most
// once (the person dismisses it and it stays away until that window resets), and it never names a number we do not have. The dismissals are remembered on this computer (a key per window, a short list).
import { NOTE_FROM, shownWindows, useUsageReport, usageKeyOf, windowSentence, type UsageViewData, type UsageWindowView } from '@browser/features/usage/usage'
import { useT } from '@browser/i18n'
import { createStore, useStore } from '../../state/store'
import { useAiIdentity } from '../model/aiIdentity'
import { useCurrentAiKey } from '../model/useCurrentAiLimit'

const STORE_KEY = 'acira.limitNotes.dismissed'
const KEEP = 40
const read = (): string[] => { try { const v = JSON.parse(window.localStorage.getItem(STORE_KEY) ?? '[]') as unknown; return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(-KEEP) : [] } catch { return [] } }
const dismissedStore = createStore<string[]>(read())
export const useDismissedNotes = (): string[] => useStore(dismissedStore, s => s)
export function dismissNote(key: string): void {
  if (dismissedStore.get().includes(key)) return
  const next = [...dismissedStore.get(), key].slice(-KEEP)
  dismissedStore.set(next)
  try { window.localStorage.setItem(STORE_KEY, JSON.stringify(next)) } catch { /* a private window: dismissed for this page */ }
}
/** PAY7: another account: the dismissed credits and payment notes were the one before's (the AI's own limits are not the account's). */
export function dropAccountNotes(): void {
  const next = dismissedStore.get().filter(k => k.startsWith('ai:'))
  if (next.length === dismissedStore.get().length) return
  dismissedStore.set(next)
  try { window.localStorage.setItem(STORE_KEY, JSON.stringify(next)) } catch { /* this page only */ }
}
export function resetNotesForTests(): void { dismissedStore.set([]); try { window.localStorage.removeItem(STORE_KEY) } catch { /* none */ } }

/** One window = one key: its connection, its id and the half hour its reset falls in (a reset time read again a few seconds apart is still the same window). */
export const aiNoteKey = (connection: string, w: Pick<UsageWindowView, 'id' | 'resetsAt'>): string => `ai:${connection}:${w.id}:${w.resetsAt === undefined ? 0 : Math.round(w.resetsAt / 1_800_000)}`
export const creditsNoteKey = (periodEnd: number | undefined): string => `credits:${periodEnd === undefined ? 0 : Math.round(periodEnd / 1_800_000)}`

/** The plan window of this AI that is at 90 % or more (the tightest), from a reading that is current: a per-minute limit and a stale reading never make a note. */
export function noteWindowOf(view: UsageViewData | undefined): (UsageWindowView & { usedFraction: number }) | undefined {
  if (!view || view.state === 'stale') return undefined
  return shownWindows(view).find(w => w.scope === 'quota' && w.usedFraction >= NOTE_FROM)
}

export interface AiNote { key: string; fraction: number; text: string }
/** The current AI's note (or null): "Claude · 5-hour limit: 92% used · resets 2:40 PM". */
export function useAiNote(chatId: string): AiNote | null {
  const t = useT()
  const connection = useCurrentAiKey(chatId)
  const view = useUsageReport(usageKeyOf(connection))?.view
  const me = useAiIdentity(chatId)
  const w = noteWindowOf(view)
  if (!w || !connection) return null
  return { key: aiNoteKey(connection, w), fraction: w.usedFraction, text: t('ulim.note.ai' as never, { name: me.ai || me.title, text: windowSentence(t as never, w) } as never) }
}
