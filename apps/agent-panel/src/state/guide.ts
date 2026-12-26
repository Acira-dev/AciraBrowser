// SPDX-License-Identifier: AGPL-3.0-only
// First-run guidance state: the onboarding step and the one-time coach marks. Both persist in main's settings
// (`onboardingDone`, `coachSeen`) with a localStorage copy so they survive a main that has no settings yet.
import { ipc } from '../ipc/client'
import { createStore, useStore } from './store'

export type OnboardingStep = 'welcome' | 'connect' | 'import' | 'try'

const LS_DONE = 'acira-agent-onboarded'
const LS_COACH = 'acira-agent-coach'

function readLocal<T>(key: string, fallback: T): T {
  try {
    const raw = globalThis.localStorage?.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}
function writeLocal(key: string, value: unknown): void {
  try { globalThis.localStorage?.setItem(key, JSON.stringify(value)) } catch { /* storage unavailable */ }
}
const saveRemote = (key: string, value: unknown) => { void ipc().invoke('settings.set', { key, value }).catch(() => undefined) }

export interface GuideState {
  /** Set once the user moved past the welcome screen in this session. */
  step?: OnboardingStep
  done: boolean
  seen: string[]
}

export const guideStore = createStore<GuideState>({ done: readLocal(LS_DONE, false), seen: readLocal<string[]>(LS_COACH, []) })
export const useGuide = <S,>(selector: (g: GuideState) => S): S => useStore(guideStore, selector)

/** Merge what main remembers (settings.get) with the local copy. */
export function hydrateGuide(remote: { onboardingDone?: unknown; coachSeen?: unknown }): void {
  guideStore.set(g => ({
    ...g,
    done: g.done || remote.onboardingDone === true,
    seen: [...new Set([...g.seen, ...(Array.isArray(remote.coachSeen) ? remote.coachSeen.filter((x): x is string => typeof x === 'string') : [])])],
  }))
}

export function setOnboardingStep(step: OnboardingStep | undefined): void {
  guideStore.set(g => ({ ...g, step }))
}

export function finishOnboarding(): void {
  guideStore.set(g => ({ ...g, done: true, step: undefined }))
  writeLocal(LS_DONE, true)
  saveRemote('onboardingDone', true)
}

/**
 * TIPS3: the side panel, a chat page and Settings are separate views of one origin, each with its own in-memory copy. A view that loaded before another one dismissed a tip
 * held an OLD list, and its next write (its own coach mark) replaced the stored list with the old one plus its own: the dismissed tip came back. Every write now starts from what
 * is stored at that moment (this view's list, the local copy, and main's list), and the other views follow a change at once (the `storage` event).
 */
export function syncGuideFromLocal(): void {
  const stored = readLocal<unknown>(LS_COACH, [])
  if (!Array.isArray(stored)) return
  const add = stored.filter((x): x is string => typeof x === 'string' && !guideStore.get().seen.includes(x))
  if (add.length) guideStore.set(g => ({ ...g, seen: [...new Set([...g.seen, ...add])] }))
}
try { globalThis.addEventListener?.('storage', (e: Event) => { if ((e as StorageEvent).key === LS_COACH) syncGuideFromLocal() }) } catch { /* no window */ }

export function markCoachSeen(id: string): void {
  syncGuideFromLocal()
  if (guideStore.get().seen.includes(id)) return
  guideStore.set(g => ({ ...g, seen: [...new Set([...g.seen, id])] }))
  const seen = guideStore.get().seen
  writeLocal(LS_COACH, seen)
  saveRemote('coachSeen', seen)
  // main's copy may hold marks a stale view never saw: never write a shorter list over it
  void ipc().invoke<unknown>('settings.get', { key: 'coachSeen' }).then(remote => {
    const extra = Array.isArray(remote) ? remote.filter((x): x is string => typeof x === 'string' && !guideStore.get().seen.includes(x)) : []
    if (!extra.length) return
    guideStore.set(g => ({ ...g, seen: [...new Set([...g.seen, ...extra])] }))
    writeLocal(LS_COACH, guideStore.get().seen)
    saveRemote('coachSeen', guideStore.get().seen)
  }, () => undefined)
}

export function resetGuideForTests(done = false): void {
  guideStore.set({ done, seen: [] })
}
