// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Acira > Behaviour: the keys (audit 99 SET-1 as amended by 26.6; builder B8). The rows are defined ONCE, in
// desktop/agent/behaviour-keys.json: the main process reads them through desktop/agent/behaviour.cjs, the chrome through
// src/features/settings/behaviour.ts, and this view here. A row's value is stored in the agent settings table under its own key; a stored value
// that is not valid for its row reads as the row's default, so nothing a bad write can break.
//
//   const glow = useBehaviour('behaviour.glow')      // React: 'off' | 'subtle' | 'full', re-renders when ANY agent view changes it
//   getBehaviour('behaviour.escStops')               // outside React (keyboard handlers)
//   setBehaviour('behaviour.sound', true)            // the Behaviour page's write
import defs from '../../../../../desktop/agent/behaviour-keys.json'

/** Every row's value type. Kept in step with behaviour-keys.json by behaviour.test.ts. */
export interface BehaviourValues {
  'behaviour.detectIntent': boolean
  'behaviour.questionsGoTo': 'ask' | 'search'
  'behaviour.unsureGoesTo': 'search' | 'ask'
  'behaviour.trySuggestions': boolean
  /** The existing Rules key, shown on this page as "Tasks start". */
  skipRuleReviewWhenCovered: boolean
  /** The default posture of every NEW chat (the first-run choice, changeable here). */
  defaultPosture: 'ask_first' | 'read_only' | 'skip_confirmations'
  'behaviour.layout': 'oneTab' | 'pinned' | 'window'
  'behaviour.pageQuestionsOpenIn': 'side' | 'tab'
  'behaviour.quickAskOpens': 'side' | 'page'
  'behaviour.chatsInSidebar': boolean
  'behaviour.recentChats': 3 | 5 | 10
  'behaviour.pagesAfterTask': 'closeUnopened' | 'closeAll' | 'keep'
  'behaviour.sidePanelAutoOpen': boolean
  'behaviour.sidePanelKeepOpen': boolean
  'behaviour.sidePanelWidth': 'narrow' | 'standard' | 'wide'
  'behaviour.glow': 'off' | 'subtle' | 'full'
  'behaviour.controlledBar': boolean
  'behaviour.pointer': boolean
  'behaviour.holdInput': boolean
  'behaviour.switchOnTakeOver': 'ownTask' | 'always' | 'never'
  'behaviour.notifyNeedsMe': boolean
  'behaviour.notifyFinished': boolean
  'behaviour.sound': boolean
  'behaviour.flashTaskbar': boolean
  'behaviour.stepsExpanded': 'expanded' | 'collapsed'
  'behaviour.textSize': 'small' | 'standard' | 'large'
  'behaviour.escStops': 'once' | 'twice' | 'off'
  'behaviour.showToolbarButton': boolean
  'behaviour.runInBackground': boolean
}

export type BehaviourKey = keyof BehaviourValues

interface Row { type: 'bool' | 'choice'; default: boolean | string | number; choices?: Array<string | number> }
const ROWS = defs.rows as unknown as Record<string, Row>

/** Every behaviour key, in the page's order. */
export const BEHAVIOUR_KEYS = Object.keys(ROWS) as BehaviourKey[]

export const BEHAVIOUR_DEFAULTS = Object.fromEntries(BEHAVIOUR_KEYS.map(key => [key, ROWS[key]!.default])) as unknown as BehaviourValues

export const isBehaviourKey = (key: string): key is BehaviourKey => Object.prototype.hasOwnProperty.call(ROWS, key)

/** The values a row offers (a bool row: [true, false]). */
export function behaviourChoices<K extends BehaviourKey>(key: K): ReadonlyArray<BehaviourValues[K]> {
  const row = ROWS[key]!
  return (row.type === 'bool' ? [true, false] : row.choices ?? []) as unknown as ReadonlyArray<BehaviourValues[K]>
}

/** A stored value, coerced to what the row allows; anything else is the default. */
export function normalizeBehaviour<K extends BehaviourKey>(key: K, raw: unknown): BehaviourValues[K] {
  const row = ROWS[key]
  if (!row) return undefined as never
  if (row.type === 'bool') return (typeof raw === 'boolean' ? raw : row.default) as BehaviourValues[K]
  return (row.choices?.includes(raw as string | number) ? raw : row.default) as BehaviourValues[K]
}

/** A row's value from a settings record (what `appStore.get().settings` holds). */
export function behaviourFrom<K extends BehaviourKey>(settings: Record<string, unknown>, key: K): BehaviourValues[K] {
  return normalizeBehaviour(key, settings[key])
}
