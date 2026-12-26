// SPDX-License-Identifier: AGPL-3.0-only
// GUARD SRV3: how the DEVICE reads what kind of control a target is, from the plain facts it collects (tag, input type, role). One reading, used by the device's own acting (tools/act.ts), the
// material reader (runtime/material.ts), the dispatcher's key handling and the step reader's rules (policy/tags/rules.ts, which left the device: it imports these, never the other way round), so
// no table or expression of the device is written twice (a copy in a cut source is what the release check's content fingerprints would find in the shipped files).

/** the plain facts of a control that these readings need */
export interface ControlFacts { tagName?: string | undefined; inputType?: string | undefined; role?: string | undefined }

export const tagOf = (t: ControlFacts): string => (t.tagName ?? '').toLowerCase()
export const inputTypeOf = (t: ControlFacts): string => (t.inputType ?? '').toLowerCase()
export const roleOf = (t: ControlFacts): string => (t.role ?? '').toLowerCase()

export type SetControl = 'checkbox' | 'radio' | 'select' | 'custom-select'
/** What a control is when it is set rather than typed into (a checkbox or switch, a radio, a select, a custom select); undefined = it is typed into or pressed. Exact comparisons, as the collectors write them. */
export function setControlOf(t: ControlFacts): SetControl | undefined {
  if ((t.tagName === 'input' && t.inputType === 'checkbox') || t.role === 'checkbox' || t.role === 'switch') return 'checkbox'
  if ((t.tagName === 'input' && t.inputType === 'radio') || t.role === 'radio') return 'radio'
  if (t.tagName === 'select') return 'select'
  if (t.tagName !== 'input' && t.tagName !== 'textarea' && (t.role === 'combobox' || t.role === 'listbox')) return 'custom-select'
  return undefined
}

/** the input types that are not typed into */
export const NON_TEXT_INPUT_TYPES: readonly string[] = ['button', 'submit', 'reset', 'checkbox', 'radio', 'image', 'file']

/** the keys that only move the focus or the caret */
export const NAV_ONLY_KEYS: ReadonlySet<string> = new Set(['tab', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown', 'escape', 'esc'])
