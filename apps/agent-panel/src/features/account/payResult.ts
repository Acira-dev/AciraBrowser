// SPDX-License-Identifier: AGPL-3.0-only
// PAY7: the result of a payment (or of a visit to the billing page) is said ONCE, where the person is: on the plan card when Settings is showing, otherwise in the panel; while neither
// is showing it waits for the next one that does. The panel and Settings are two views of one origin: what waits, what was said and "a plan card is showing" are kept in localStorage, so a result is not
// said twice, and not again after a restart.
// PAY9: it is always a LINE: the plan card's sentence row, or the line above the message box (TaskGateCards.tsx LowTasksLine). Never a floating message: that covered the page. Settings without its card yet
// (it is drawn after the account was read, or another page is open) simply waits for the card.
import { appStore } from '../../state/app'
import { createStore } from '../../state/store'

/** `mark`: the plan it speaks about (checkout.ts markKey): when the plan is no longer that, the line goes. */
export interface PayResult { id: number; text: string; userId?: string; mark?: string; /** PAY15: "Checkout closed. Nothing was charged.": over once "Check again" has answered */ closed?: true }
const PENDING = 'acira.pay.result'
const SAID = 'acira.pay.said'
const CARD = 'acira.pay.cardAt'
/** A shown card writes its time every second; older than this, there is none. */
const CARD_FRESH_MS = 2_500
/** The result this panel shows above its message box, until it is closed or no longer true. */
export const resultLineStore = createStore<PayResult | null>(null)
/** PAY11: when that line first stood there to be read; BEHIND: it waits behind the line that asks for a new card. */
const BEHIND = Infinity
let readAt: number | null = null
export const resultDrawn = (behind: boolean): void => { readAt = behind ? BEHIND : readAt === null || readAt === BEHIND ? Date.now() : readAt }
/** One view is the panel and a moment later Settings, and it is visible before it is told which: a line that hardly stood there belongs to the plan card that takes its place. */
const HARDLY_MS = 3_000

const read = (key: string): string | null => { try { return localStorage.getItem(key) } catch { return null } }
const write = (key: string, value: string | null): void => { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value) } catch { /* no storage: this view only */ } }
const saidList = (): string[] => (read(SAID) ?? '').split(',').filter(Boolean)
export const wasSaid = (id: number): boolean => saidList().includes(String(id))
const markSaid = (id: number): void => write(SAID, [...saidList().filter(x => x !== String(id)), String(id)].slice(-20).join(','))

let memory: (PayResult & { at: number }) | null = null
let card: ((r: PayResult) => void) | null = null
let timer: ReturnType<typeof setInterval> | undefined

const pending = (): (PayResult & { at: number }) | null => {
  try { const v = JSON.parse(read(PENDING) ?? 'null') as (PayResult & { at: number }) | null; return v && typeof v.text === 'string' && typeof v.id === 'number' ? v : memory } catch { return memory }
}
const drop = (): void => {
  memory = null
  write(PENDING, null)
  if (timer !== undefined) { clearInterval(timer); timer = undefined }
}

export function presentResult(): void {
  const r = pending()
  if (!r || wasSaid(r.id)) { if (r) drop(); return }
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
  if (card) { markSaid(r.id); drop(); card(r); return }
  if (Date.now() - Number(read(CARD) ?? 0) < CARD_FRESH_MS) return // Settings is showing in another view: it is said there
  if (appStore.get().surface === 'settings') return
  markSaid(r.id)
  drop()
  readAt = null
  resultLineStore.set({ id: r.id, text: r.text, ...(r.userId ? { userId: r.userId } : {}), ...(r.mark ? { mark: r.mark } : {}), ...(r.closed ? { closed: r.closed } : {}) })
}

export function sayResult(r: PayResult): void {
  if (wasSaid(r.id)) return
  memory = { ...r, at: Date.now() }
  write(PENDING, JSON.stringify(memory))
  presentResult()
  if (pending() && timer === undefined) timer = setInterval(presentResult, 500)
}

/** PAY9: a line for the plan card of THIS view alone ("You're in." after signing in there): shown at once, or as soon as the card is drawn. */
let forCard: PayResult | null = null
export function sayOnCard(r: PayResult): void { if (card) card(r); else forCard = r }

/** The plan card's page is open in this view: while it is showing it takes results. */
export function watchCard(take: (r: PayResult) => void): () => void {
  card = take
  if (forCard) { take(forCard); forCard = null }
  const line = resultLineStore.get()
  if (line && readAt !== null && Date.now() - readAt < HARDLY_MS) { resultLineStore.set(null); take(line) }
  const beat = () => { if (document.visibilityState !== 'hidden') { write(CARD, String(Date.now())); presentResult() } }
  beat()
  const every = setInterval(beat, 1_000)
  document.addEventListener('visibilitychange', beat)
  window.addEventListener('focus', beat)
  return () => {
    if (card === take) card = null
    clearInterval(every)
    document.removeEventListener('visibilitychange', beat)
    window.removeEventListener('focus', beat)
    write(CARD, null)
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('focus', presentResult)
  window.addEventListener('storage', e => { if (e.key === PENDING) presentResult() })
  document.addEventListener('visibilitychange', presentResult)
}

/** PAY10: what is left to say when the account is gone from this window (signed out, deleted): a line on the sign-in form that took its place, until somebody signs in (gate.ts). */
export const goneLineStore = createStore<string | null>(null)

/** The account changed: nothing about the one before is said or left on screen. */
export function forgetResults(): void {
  drop()
  resultLineStore.set(null)
  forCard = null
}
