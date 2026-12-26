// SPDX-License-Identifier: AGPL-3.0-only
// EXEC2 port C: what an act step says about itself, in one fixed word, and what a typed field now shows.
//
// Re-implemented (not copied) for Acira from:
//   - nanobrowser src/browser-control/core/interaction/evidence.ts (Apache-2.0, https://github.com/nanobrowser/nanobrowser): an action reports what came of it
//     (the page reacted / nothing happened) instead of "dispatched";
//   - browser-use browser_use/browser_harness ax.py `_act` / `type` (MIT, Copyright (c) 2024 Gregor Zunic, https://github.com/browser-use/browser-use): one result line
//     ("navigated to ... / page changed / no change") and the read-back "field now shows X" after typing.
// Pure functions: nothing here touches a page, allows or runs anything. The field's value is shown only where the engine would show it anyway (see fieldNowShows).

/**
 * The one fixed word every act result carries: data.effect (an identifier, so the page-text envelope leaves it alone) and "Effect: no change." at the end of the text.
 * no_change = the page looks the same as before the step; page_changed = something on the page differs (or the typed field holds the value); navigated = a new document
 * loaded; new_tab = the step opened a tab or popup; dialog = a JavaScript confirm/prompt is WAITING for handle_dialog (REGFIX-B: an alert() that was already closed is not this word; it is reported as a plain sentence and the step keeps its page-changed / no-change word).
 */
export type ActEffect = 'no_change' | 'page_changed' | 'navigated' | 'new_tab' | 'dialog' | 'unclear'

export const ACT_EFFECTS: readonly ActEffect[] = ['no_change', 'page_changed', 'navigated', 'new_tab', 'dialog', 'unclear']

/**
 * JOB0 W1: three-valued, as in nanobrowser (evidence verdict changed / none / unattributable): `unclear` = the step's own region keeps changing by itself (a ticker, a chat widget), so
 * what the step did cannot be told from what the page does anyway. It is NOT "no change": the no-effect stop (loop-guards) counts only `no_change`, as nanobrowser guards.ts:61-70 counts only
 * `none`; it still opens verification debt (nanobrowser completion.ts:22 `none || unattributable`).
 */
const WORDS: Record<ActEffect, string> = { no_change: 'no change', page_changed: 'page changed', navigated: 'navigated', new_tab: 'new tab', dialog: 'dialog', unclear: 'unclear' }
const SENTENCES: Partial<Record<ActEffect, string>> = { unclear: 'Effect: unclear (the page keeps changing by itself, so this step\'s own result cannot be told; look at the page to check).' }

export interface EffectInput {
  /** a JavaScript dialog is WAITING for handle_dialog (REGFIX-B: act no longer sets this for a dialog the engine's gate already closed) */
  dialog?: boolean
  /** the action opened a tab or popup */
  openedTab?: boolean
  /** the main frame loaded a new document */
  navigated?: boolean
  /** the page's snapshot differs from the one before the action; undefined = the step did not ask for a diff (nothing known) */
  diffChanged?: boolean
  /** typing / filling: the field was read back and holds something (what the step intended, or at least a value) */
  fieldHolds?: boolean
  /** EXEC4 A4/B: what the step did to its OWN target and region (cdp/effect-evidence.ts); when given it replaces the page-wide diff for the word. 'unattributable' (the region keeps changing by itself) is said as its own word, `unclear`, never as no_change. */
  evidence?: 'changed' | 'none' | 'unattributable'
}

/** Pure: the word for what the page did after the step, or undefined when nothing was observed (a step that asked for no diff and saw no event). */
export function effectOf(i: EffectInput): ActEffect | undefined {
  if (i.dialog) return 'dialog'
  if (i.openedTab) return 'new_tab'
  if (i.navigated) return 'navigated'
  if (i.fieldHolds) return 'page_changed'
  if (i.evidence) return i.evidence === 'changed' ? 'page_changed' : i.evidence === 'unattributable' ? 'unclear' : 'no_change'
  if (i.diffChanged === undefined) return undefined
  return i.diffChanged ? 'page_changed' : 'no_change'
}

/** The sentence at the end of an act result's text. */
export function effectSentence(effect: ActEffect | undefined): string {
  return effect ? (SENTENCES[effect] ?? `Effect: ${WORDS[effect]}.`) : ''
}

/** Kinds of act step whose repeat with "no change" says the step is not working (a hover, focus or scroll legitimately changes nothing the snapshot shows). */
export const NO_EFFECT_KINDS: ReadonlySet<string> = new Set(['click', 'type', 'fill', 'press', 'select', 'check', 'uncheck'])

const CARD_LOOKING = /\d(?:[ -]?\d){12,18}/

export interface ShowOptions {
  /** the field is a password / card / one-time code (from the live element's facts), or the engine holds vault-filled values: the value is never shown */
  hidden: boolean
  /** the host's scrubber of registered secrets: a value it would change is not shown at all */
  scrub?: (text: string) => string
}

/**
 * Pure: the sentence that tells the model what a text field holds after typing, when it is not what was typed. Empty when the value must not be shown
 * (a secret or masked category, a value the secret scrubber would change, anything that looks like a card number): then the caller keeps today's wording
 * (lengths only). An empty field is said to be empty (that reveals nothing).
 */
export function fieldNowShows(actual: string, o: ShowOptions): string {
  if (o.hidden) return ''
  if (actual === '') return ' The field is empty now.'
  const scrubbed = o.scrub ? o.scrub(actual) : actual
  if (scrubbed !== actual) return ''
  if (CARD_LOOKING.test(actual)) return ''
  const shown = actual.replace(/\s+/g, ' ').trim()
  return ` The field now shows "${shown.slice(0, 80)}${shown.length > 80 ? '…' : ''}".`
}
