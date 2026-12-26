// SPDX-License-Identifier: AGPL-3.0-only
// What the thread and the box share (the design of 21 Dec 2026: the plan is not a card in the chat, it is what the box shows). The run's own part of the thread still owns the plan (RunBlock: its state, its edits, its decision); it
// draws it INTO the box through this place, so nothing about who decides changes. Without a box on screen (a test, an archived chat) it is drawn where it is.
import { useLayoutEffect, useSyncExternalStore } from 'react'

let place: HTMLElement | null = null
const held = new Set<symbol>(), listeners = new Set<() => void>()
const tell = () => { for (const l of [...listeners]) l() }
const on = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
/** The box's element for a plan (Dock.tsx). */
export const setPlanPlace = (n: HTMLElement | null): void => { if (n === place) return; place = n; tell() }
export const usePlanPlace = (): HTMLElement | null => useSyncExternalStore(on, () => place, () => null)
/** While something is opened inside a plan or a question the chat behind it dims and rides up, as for every menu of the box. */
export function useBoxOver(open: boolean): void { useLayoutEffect(() => { if (!open) return undefined; const me = Symbol('over'); held.add(me); tell(); return () => { held.delete(me); tell() } }, [open]) }
export const useIsOver = (): boolean => useSyncExternalStore(on, () => held.size > 0, () => false)
