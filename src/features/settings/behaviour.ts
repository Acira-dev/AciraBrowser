// SPDX-License-Identifier: AGPL-3.0-only
/* Settings > Acira > Behaviour, the chrome's side (audit 99 SET-1, builder B8). The rows are defined once, in desktop/agent/behaviour-keys.json (the main process
 * reads them through desktop/agent/behaviour.cjs, the agent view through agent-panel features/behaviour). The chrome (the New Tab box, the toolbar, the sidebar,
 * the lights) never reads settings itself: main puts the current value of every row on the agent state it already pushes to this window (`aciraAgentic.state()`,
 * `onState`; key `behaviour`), so a row flipped on the Behaviour page reaches the chrome at once with no restart.
 *
 *   const detect = useBehaviour('behaviour.detectIntent');      // React; the row's default until main has pushed, and for any value the row does not offer
 *   behaviourNow('behaviour.showToolbarButton');                // not React (event handlers)
 *
 * Never read a behaviour row from anywhere else in the chrome, and never invent a setting store of your own. */
import { useSyncExternalStore } from 'react';
import defs from '../../../desktop/agent/behaviour-keys.json';
import { agentApi, rawAgentBridge, subscribeAgentEnabled } from './agentSwitch';

/** Every row's value type; behaviour-keys.json is the list (tests/behaviour-chrome.test.ts keeps the two equal). */
export interface BehaviourValues {
  'behaviour.detectIntent': boolean;
  'behaviour.questionsGoTo': 'ask' | 'search';
  'behaviour.unsureGoesTo': 'search' | 'ask';
  'behaviour.trySuggestions': boolean;
  /** The existing Rules key, shown on the Behaviour page as "Tasks start". */
  skipRuleReviewWhenCovered: boolean;
  /** The default posture of every new chat. */
  defaultPosture: 'ask_first' | 'read_only' | 'skip_confirmations';
  'behaviour.layout': 'oneTab' | 'pinned' | 'window';
  'behaviour.pageQuestionsOpenIn': 'side' | 'tab';
  'behaviour.quickAskOpens': 'side' | 'page';
  'behaviour.chatsInSidebar': boolean;
  'behaviour.recentChats': 3 | 5 | 10;
  'behaviour.pagesAfterTask': 'closeUnopened' | 'closeAll' | 'keep';
  'behaviour.sidePanelAutoOpen': boolean;
  'behaviour.sidePanelKeepOpen': boolean;
  'behaviour.sidePanelWidth': 'narrow' | 'standard' | 'wide';
  'behaviour.glow': 'off' | 'subtle' | 'full';
  'behaviour.controlledBar': boolean;
  'behaviour.pointer': boolean;
  'behaviour.holdInput': boolean;
  'behaviour.switchOnTakeOver': 'ownTask' | 'always' | 'never';
  'behaviour.notifyNeedsMe': boolean;
  'behaviour.notifyFinished': boolean;
  'behaviour.sound': boolean;
  'behaviour.flashTaskbar': boolean;
  'behaviour.stepsExpanded': 'expanded' | 'collapsed';
  'behaviour.textSize': 'small' | 'standard' | 'large';
  'behaviour.escStops': 'once' | 'twice' | 'off';
  'behaviour.showToolbarButton': boolean;
  'behaviour.runInBackground': boolean;
}
export type BehaviourKey = keyof BehaviourValues;

interface Row { type: 'bool' | 'choice'; default: boolean | string | number; choices?: Array<string | number> }
const ROWS = defs.rows as unknown as Record<string, Row>;

/** Every behaviour key, in the page's order. */
export const BEHAVIOUR_KEYS = Object.keys(ROWS) as BehaviourKey[];
export const BEHAVIOUR_DEFAULTS = Object.fromEntries(BEHAVIOUR_KEYS.map((key) => [key, ROWS[key]!.default])) as unknown as BehaviourValues;

/** A pushed value, coerced to what the row offers; anything else is the row's default. */
export function normalizeBehaviour<K extends BehaviourKey>(key: K, raw: unknown): BehaviourValues[K] {
  const row = ROWS[key];
  if (!row) return undefined as never;
  if (row.type === 'bool') return (typeof raw === 'boolean' ? raw : row.default) as BehaviourValues[K];
  return (row.choices?.includes(raw as string | number) ? raw : row.default) as BehaviourValues[K];
}

type Bridge = { state?: () => { behaviour?: Record<string, unknown> }; onState?: (listener: () => void) => () => void };
const bridge = (): Bridge | undefined => agentApi<Bridge>(); // R101 UI-1: undefined while the agent is switched off (every row then reads its default)

/** The row's value now: what main last pushed, else the default (no agent in this window, or main has not pushed yet). */
export function behaviourNow<K extends BehaviourKey>(key: K): BehaviourValues[K] {
  let pushed: Record<string, unknown> | undefined;
  try { pushed = bridge()?.state?.().behaviour; } catch { pushed = undefined; }
  return normalizeBehaviour(key, pushed?.[key]);
}

/** Calls `listener` whenever main pushes the agent state (which carries the rows). Returns the unsubscribe. */
export function subscribeBehaviour(listener: () => void): () => void {
  // R101 UI-1: state pushes are followed through the raw bridge (they keep coming while the agent is off), and a flip of the switch re-reads every row
  const offFlip = subscribeAgentEnabled(listener);
  let offState: void | (() => void);
  try { offState = rawAgentBridge<Bridge>()?.onState?.(listener); } catch { offState = undefined; }
  return () => { offFlip(); try { if (typeof offState === 'function') offState(); } catch { /* gone */ } };
}

/** React: one row's current value; re-renders when the person flips it on the Behaviour page. */
export function useBehaviour<K extends BehaviourKey>(key: K): BehaviourValues[K] {
  return useSyncExternalStore(subscribeBehaviour, () => behaviourNow(key), () => BEHAVIOUR_DEFAULTS[key]);
}
