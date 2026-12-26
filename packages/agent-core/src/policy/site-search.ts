// SPDX-License-Identifier: AGPL-3.0-only
// CARD2 (RULED 11 Dec 2026 by the founder: "if I search in Amazon, that's normal ... but if it submits something, that's bad"): is this typing step a SITE SEARCH?
//
// A run with no accepted card may read, navigate and search with no card; its first step of any other kind shows the one card (runtime/dispatcher.ts `cutoffStep`). This is the whole difference between
// the two kinds of typing, read from the PAGE's structure on the device and never from words or a list of sites:
//   - the page declares the control a search box (type=search, role=searchbox, enterkeyhint / autocomplete search, inside role=search / <search>: cdp/target-facts.ts `declaredSearch`), or
//   - by SHAPE: the control is the only visible free-text control of its form, and that form holds no text area and no password / e-mail / phone / number / url / file control (`formLoneText`).
// Either way a control inside a form must belong to a GET form that goes to the page's own site and holds no secret. The proof that it was "just a search" is OBSERVED afterwards, not assumed: the
// navigation the page then makes is judged as always (a POST, or a destination on another site, is the "page submitted by itself" path and is asked there).
// A control outside any form (a script-only search box) is a search only on the explicit signals of the first line. Pure; never throws; never reads the typed text.

import type { ActionFacts, TargetFacts } from '../contracts'
import { etldPlusOne } from '../runtime/util'
import { formSideStrict } from './tags/matcher' // FIX30

const inputTypeOf = (t: TargetFacts): string => (t.inputType ?? '').toLowerCase()

function declared(t: TargetFacts): boolean {
  return t.declaredSearch === true || (t.role ?? '').toLowerCase() === 'searchbox' || inputTypeOf(t) === 'search' || /(?:^|\s)search(?:\s|$)/i.test(t.autocomplete ?? '')
}

/** The form of the control (when it is in one) is a GET form to the page's own site with no secret in it. */
function plainGetForm(t: TargetFacts, pageUrl: string | undefined): boolean {
  // SIMPLE1: a form whose only secret-looking control is a file chooser and that goes by GET (a search form with a "search by image" chooser beside the box) sends only what was typed; a password / card /
  // one-time-code control, a form too large to read, or a POST keeps it a secret-bearing form (`formFileOnly` is the page's own reading: cdp/target-facts.ts)
  if (t.formSecret === true && !(t.formFileOnly === true && (t.formMethod ?? 'get').toLowerCase() === 'get')) return false
  if (t.formMethod === undefined && t.formAction === undefined) return true // not in a form
  if ((t.formMethod ?? 'get').toLowerCase() !== 'get') return false
  if (t.formAction === undefined) return true
  const site = etldPlusOne(t.formAction)
  return site !== '' && !!pageUrl && site === etldPlusOne(pageUrl)
}

/** The target of the typing step, when the step types into exactly one control. */
function typedTarget(facts: ActionFacts): TargetFacts | undefined {
  if (facts.kind === 'type') return facts.fields && facts.fields.length > 0 ? undefined : facts.target
  // SIMPLE1 (real run g3-search: "Filled 'Search Wikipedia'" was held as typing): a fill of ONE control by its ref carries that control as the step's `target` (no `fields`), a fill of several fields carries
  // `fields`; one field is the typed target, more than one is not a single search box
  if (facts.kind === 'fill') return facts.fields && facts.fields.length > 0 ? (facts.fields.length === 1 ? facts.fields[0]!.target : undefined) : facts.target
  if (facts.kind === 'press') return facts.target // FIX30: a key pressed into a control (a printable key types its character; Enter submits the form of the control)
  return undefined
}

const CTRL_MODS = new Set(['control', 'ctrl', 'meta', 'cmd', 'command', 'controlormeta', 'super', 'win'])
/** keys that move or leave and put no character anywhere (a closed list of key NAMES, not words) */
const NAV_KEYS = new Set(['tab', 'escape', 'esc', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'up', 'down', 'left', 'right', 'pageup', 'pagedown', 'home', 'end', 'shift', 'control', 'ctrl', 'alt', 'meta', 'capslock', 'contextmenu', 'pause', 'printscreen'])

/** a control that takes typed text (the page's own fact `isTextEntry`, else the role / tag / type the tool read) */
function textish(t: TargetFacts | undefined): boolean {
  if (!t) return false
  if (t.isTextEntry === true) return true
  const role = (t.role ?? '').toLowerCase()
  if (role === 'textbox' || role === 'searchbox' || role === 'combobox' || role === 'spinbutton') return true
  const tag = (t.tagName ?? '').toLowerCase()
  if (tag === 'textarea') return true
  return tag === 'input' && !['button', 'submit', 'reset', 'checkbox', 'radio', 'image', 'file', 'range', 'color'].includes(inputTypeOf(t))
}

/**
 * FIX30 (R9-01): does this key press put characters into a field? Every way of putting characters in counts as typing for the cutoff: a printable key (one at a time), a paste / cut / undo / redo
 * chord, Backspace / Delete / Space into a text control, an unknown key name (it could be text), and Enter into a text control (it submits the form or adds a line; allowed only where the search
 * rule allows a search submit, the caller's `isSiteSearch`). Arrows, Tab, Escape, PageDown, Home / End and the function keys stay free. Pure; reads the tool's own `keys` and the page's facts.
 */
export function pressTypesText(facts: ActionFacts): boolean {
  if (facts.kind !== 'press') return false
  const raw = (facts.keys ?? '').trim()
  if (raw === '') return false
  let key: string
  let mods: string[]
  if (raw.endsWith('+')) {
    key = '+'
    mods = raw.slice(0, -1).split('+').filter(Boolean)
  } else {
    const parts = raw.split('+')
    key = parts[parts.length - 1] as string
    mods = parts.slice(0, -1)
  }
  mods = mods.map((m) => m.trim().toLowerCase())
  const k = key.trim().toLowerCase()
  if (mods.some((m) => CTRL_MODS.has(m))) return ['v', 'x', 'z', 'y', 'insert', 'backspace', 'delete', 'del'].includes(k)
  if (k === 'insert') return mods.includes('shift') // Shift+Insert pastes
  if ([...key].length === 1) return true // a printable character (also with Shift / Alt)
  if (['space', 'spacebar', 'backspace', 'delete', 'del', 'enter', 'return'].includes(k)) return textish(facts.target)
  if (NAV_KEYS.has(k) || /^f\d{1,2}$/.test(k)) return false
  return true // a key name nobody listed could be text: strict
}

/** Does this step type into a site search box (and nothing else)? */
export function isSiteSearch(facts: ActionFacts): boolean {
  try {
    return isSearchControl(typedTarget(facts), facts.url)
  } catch {
    return false
  }
}

/** SEARCH2: the structural test of the control alone (any step kind): a GET form to the page's own site, one free-text control, no secret, not a state-changing form (R9-02). */
export function isSearchControl(t: TargetFacts | undefined, pageUrl: string | undefined): boolean {
  try {
    if (!t) return false
    if (t.isCredentialField === true || t.isPaymentField === true || t.isOtpField === true) return false
    if (!plainGetForm(t, pageUrl)) return false
    if (formSideStrict(t, pageUrl) !== undefined) return false // FIX30 (R9-02): a form whose address the device tags as changing something (close an account, add to a cart, unsubscribe) is a submit, not a search
    const inForm = t.formMethod !== undefined || t.formAction !== undefined
    return declared(t) || (inForm && t.formLoneText === true)
  } catch {
    return false
  }
}

/** Is this step typing text into a page control (a typing step, or a fill of fields)? Read from the tool's own kind, never from a verdict. */
export function typesText(facts: ActionFacts): boolean {
  return facts.kind === 'type' || facts.kind === 'fill' || pressTypesText(facts) // FIX30: and every key press that puts a character into a field
}
