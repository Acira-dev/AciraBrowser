// SPDX-License-Identifier: AGPL-3.0-only
// Tiny external store (useSyncExternalStore) so the panel needs no state library.
import { useRef, useSyncExternalStore } from 'react'

export interface Store<T> {
  get(): T
  set(next: T | ((prev: T) => T)): void
  subscribe(fn: () => void): () => void
}

export function createStore<T>(initial: T): Store<T> {
  let state = initial
  const subs = new Set<() => void>()
  return {
    get: () => state,
    set(next) {
      const value = typeof next === 'function' ? (next as (p: T) => T)(state) : next
      if (Object.is(value, state)) return
      state = value
      for (const fn of [...subs]) fn()
    },
    subscribe(fn) {
      subs.add(fn)
      return () => subs.delete(fn)
    },
  }
}

/** Select a slice. The selector must return a stable reference for unchanged data (pick fields, do not build objects). */
export function useStore<T, S>(store: Store<T>, selector: (s: T) => S): S {
  return useSyncExternalStore(store.subscribe, () => selector(store.get()), () => selector(store.get()))
}

/** Select with a shallow-equal guard for selectors that build small arrays/objects. */
export function useStoreShallow<T, S>(store: Store<T>, selector: (s: T) => S): S {
  const last = useRef<S | undefined>(undefined)
  return useSyncExternalStore(
    store.subscribe,
    () => {
      const next = selector(store.get())
      if (last.current !== undefined && shallowEqual(last.current, next)) return last.current
      last.current = next
      return next
    },
    () => selector(store.get()),
  )
}

export function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  if (ka.length !== kb.length) return false
  for (const k of ka) if (!Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false
  return true
}
