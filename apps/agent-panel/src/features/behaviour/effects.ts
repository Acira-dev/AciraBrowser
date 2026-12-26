// SPDX-License-Identifier: AGPL-3.0-only
// What a Behaviour row does in the agent view itself (audit 99 SET-1): the rows that are a look of the view, not a decision somebody else reads. Applied once per view and again whenever the row changes (any view).
import { appStore } from '../../state/app'
import { getBehaviour } from './useBehaviour'
import './behaviour.css'

function apply(): void {
  if (typeof document === 'undefined') return
  const size = getBehaviour('behaviour.textSize')
  if (document.documentElement.dataset.textSize !== size) document.documentElement.dataset.textSize = size
}

let installed = false
/** Subscribes the view to the rows it shows. Safe to call more than once. */
export function installBehaviourEffects(): void {
  if (installed) return
  installed = true
  apply()
  appStore.subscribe(apply)
}
