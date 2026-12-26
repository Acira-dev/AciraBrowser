// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-RULES (package A): the card light. While the person types, the SAME deterministic reading the runtime does at Enter (policy/intent.ts
// `taskIntent`) is run on the draft, locally and instantly, so the message box can say BEFORE Enter whether a plan card will come first. Pure:
// the person's own words, the chosen mode and nothing else (never page or model text). The renderer shows this; it never decides anything: the
// runtime recomputes the same reading from the words it receives, and the only thing the renderer can send is a request for MORE caution
// (`forceCard`), which the core validates and honours by raising the engine card for a read or chat message (tightening only).
//
// States (what the light shows):
//   lit       the engine reads the draft as acting, or (PLAN-FIRST) as a typed task that reads pages, under Ask first: "A plan card comes first". It cannot be turned off for such a draft.
//   dim       the draft is chat or reading: no card. Clicking it asks for one for THIS message ("Show me the plan first").
//   forced    the person asked for the card for this message (a read / chat draft under Ask first): lit by them; a second click withdraws it.
//   free      Act freely: no plan card in this mode. Clicking switches THIS message to Ask first (the chosen mode is not changed).
//   free_on   Act freely, and the person switched this message to Ask first: the card comes first.
//   read_only Read only: the agent cannot act, so there is nothing to plan.
// The reading for an acting draft under Ask first is exactly what `RunManager.preRunCard` does with `taskIntent` (same function, same input).

import type { Posture } from '../contracts'
import { browsesPages, engineWantsCard, instructionOf, taskIntent, type IntentContext, type TaskIntent } from './intent'
import { asksForRepeat } from './repeat-ask'

/** The message carries pasted material: the intent reader's own paste signal, or a fenced / quoted block (ASCII only: this file is part of the browser's one-byte bundle) */
function carriesPaste(message: string): boolean {
  return instructionOf(String(message ?? '')).pasted || /```|^[ \t]*>/m.test(String(message ?? ''))
}

/**
 * PLAN-FIRST (the founder, 19 Dec 2026: "people should be able to do anything just at least the plan comes"): under Ask first a task the person TYPED that opens, searches or reads pages gets the plan card
 * first, as a task that acts does (policy/intent.ts browsesPages: a site, the page in front, a browsing verb or the web named; not "tell me a joke"). Not a message that carries pasted material (a pasted text to summarise browses nothing, and the sites a paste names are not the person's) and not plain chat. The run
 * manager asks the decision server for this card through the record's `forced` field (the one the live server honours); the light reads the same function, so it never promises a card that does not come.
 */
export function readingPlanWanted(message: string, intent: Pick<TaskIntent, 'kind' | 'actionClasses'>): boolean {
  // (review: a short noun request, "latest news on AI browsers", is read as chat but clearly browses: it gets the plan too)
  return (intent.kind === 'read' || intent.kind === 'chat') && intent.actionClasses.length === 0 && !carriesPaste(message) && browsesPages(message)
}

export type CardLightState = 'lit' | 'dim' | 'forced' | 'free' | 'free_on' | 'read_only'

export interface CardLight {
  state: CardLightState
  /** The engine's reading of the draft. */
  intent: TaskIntent
  /** True when a plan card will come first for this message as it would be sent. */
  card: boolean
  /** The person can click the light to change what happens to THIS message. */
  clickable: boolean
  /** The tooltip / aria key (catalogs: `cardlight.<tip>`). */
  tip: 'lit' | 'dim' | 'forced' | 'free' | 'free_on' | 'read_only'
}

export interface CardLightOptions extends IntentContext {
  /** The person clicked the light for THIS message (reset when it is sent). */
  forced?: boolean
}

/** What the light shows for `draft` under `posture`. Pure, synchronous, never throws. */
export function cardLight(draft: string, posture: Posture, opts: CardLightOptions = {}): CardLight {
  const intent = taskIntent(draft, opts.currentUrl ? { currentUrl: opts.currentUrl } : {})
  const forced = opts.forced === true
  if (posture === 'read_only') return { state: 'read_only', intent, card: false, clickable: false, tip: 'read_only' }
  if (posture === 'skip_confirmations') {
    return forced
      ? { state: 'free_on', intent, card: true, clickable: true, tip: 'free_on' }
      : { state: 'free', intent, card: false, clickable: true, tip: 'free' }
  }
  // 14.12 clarity (C4): a message asking for a repeating task gets the schedule card, not a plan card up front (run-manager preRunCard reads the same function)
  if (!forced && asksForRepeat(draft)) return { state: 'dim', intent, card: false, clickable: true, tip: 'dim' }
  if (engineWantsCard(intent) || readingPlanWanted(draft, intent)) return { state: 'lit', intent, card: true, clickable: false, tip: 'lit' }
  return forced
    ? { state: 'forced', intent, card: true, clickable: true, tip: 'forced' }
    : { state: 'dim', intent, card: false, clickable: true, tip: 'dim' }
}

/**
 * What the send request carries for the light's state. Only ever tightens: `forceCard` asks for the card, and a message switched from Act freely
 * goes out as Ask first. The core validates both (compose.ts `send`), so a renderer cannot use them to loosen anything.
 */
export function sendOptionsFor(draft: string, posture: Posture, opts: CardLightOptions = {}): { posture: Posture; forceCard?: true } {
  const light = cardLight(draft, posture, opts)
  if (light.state === 'forced' || light.state === 'free_on') return { posture: 'ask_first', forceCard: true }
  return { posture }
}
