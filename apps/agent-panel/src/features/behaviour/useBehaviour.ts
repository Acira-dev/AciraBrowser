// SPDX-License-Identifier: AGPL-3.0-only
// The agent view's reader and writer of the Behaviour rows (audit 99 SET-1; keys.ts has the list). The values live in the same `settings` record the
// rest of the panel reads (state/app.ts loadSettings), so a row is already known when the view first paints, and a row flipped in ANY agent view
// (the Settings page, the side panel, a chat page) reaches every other one at once.
import { appStore, installBehaviourSync, saveSetting, useApp } from '../../state/app'
import { behaviourFrom, normalizeBehaviour, type BehaviourKey, type BehaviourValues } from './keys'

/** React: one row's current value (its default until the stored value is known, and for anything the row does not offer). */
export function useBehaviour<K extends BehaviourKey>(key: K): BehaviourValues[K] {
  installBehaviourSync()
  return useApp(s => behaviourFrom(s.settings, key))
}

/** Not React (keyboard handlers, effects): the row's current value. */
export function getBehaviour<K extends BehaviourKey>(key: K): BehaviourValues[K] {
  return behaviourFrom(appStore.get().settings, key)
}

/** Writes a row (the Behaviour page). A value the row does not offer is refused, so the stored value is always one the rest of Acira understands. */
export function setBehaviour<K extends BehaviourKey>(key: K, value: BehaviourValues[K]): Promise<void> {
  if (normalizeBehaviour(key, value) !== value) return Promise.resolve()
  return saveSetting(key, value)
}
