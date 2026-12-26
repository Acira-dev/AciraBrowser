// SPDX-License-Identifier: AGPL-3.0-or-later
// EXEC5a item 2: autocomplete inputs (city, airport, address, company): type, settle, read the suggestions, click the match, Tab to commit, verify the field is not empty, put the old
// value back when nothing matched.
//
// Ported for Acira from Skyvern (https://github.com/Skyvern-AI/skyvern, AGPL-3.0) skyvern/webeye/actions/handler.py:
//   - 10453-10920 (`input_text` finishing: the autocomplete ladder, `_press_autocomplete_commit_tab`, `_autocomplete_left_field_empty`, the restore of "its previous text" and the
//     `NoSuitableAutoCompleteOption` failure that says whether the previous text could be put back),
//   - 13204-13420 (`choose_auto_completion_dropdown`: type, wait 1 s, read the new elements, a deterministic match first, click, read the input back),
//   - 13607-13800 (`input_or_auto_complete_input`: the ladder of values: the typed value, then broader values, then a tweaked value, under a time budget).
// REBUILT (reasons): the originals ask a language model for the broader and tweaked values and for the best suggestion; here the ladder is deterministic and bounded: the text itself,
// then the text without a trailing detail (after a comma, an apartment / unit / suite part, the last word), each kept at 60 percent of the original length at least, because a suggestion
// found for a much shorter text may be another place. The suggestion is chosen by the same unique-match rule as every dropdown (tools/option-match.ts, tools/combobox.ts); two equal
// suggestions are refused. Whatever the field held before is read here ONLY to be put back (never returned to the model).

import { callOnElement } from '../cdp/input/geometry'

/** The values to type, in order: the text, then shorter forms of it (never shorter than 60 percent of the original, never empty, no duplicates). At most 4. */
export function tweakLadder(text: string): string[] {
  const original = text.replace(/\s+/g, ' ').trim()
  const out: string[] = [text]
  const seen = new Set<string>([original.toLowerCase()])
  const push = (candidate: string): void => {
    const c = candidate.replace(/\s+/g, ' ').replace(/[\s,;.-]+$/, '').trim()
    if (c.length < 3 || c.length < original.length * 0.6 || seen.has(c.toLowerCase())) return
    seen.add(c.toLowerCase())
    out.push(c)
  }
  // 1. the part before the first comma / semicolon ("12 Main Street, Springfield, IL" -> "12 Main Street")
  push(original.split(/[,;]/)[0] ?? '')
  // 2. without a trailing apartment / unit / suite / floor / number sign part
  push(original.replace(/\s+(?:apt|apartment|unit|suite|ste|floor|fl|room|rm|#)\b.*$/i, '').replace(/\s*#.*$/, ''))
  // 3. without the last word (three words or more)
  const words = original.split(' ')
  if (words.length >= 3) push(words.slice(0, -1).join(' '))
  return out.slice(0, 4)
}

/** The value a field holds now (to put it back later). Undefined when it cannot be read; never shown to the model. */
export async function readFieldValue(session: Parameters<typeof callOnElement>[0], backendNodeId: number): Promise<string | undefined> {
  try {
    const v = await callOnElement(session, backendNodeId, `function(){return typeof this.value==='string'?this.value:(this.isContentEditable?String(this.innerText||''):null)}`)
    return typeof v === 'string' ? v : undefined
  } catch {
    return undefined
  }
}

/** True when the field holds nothing at all (after the commit: an autocomplete that rejects unmatched text clears itself on blur). */
export async function fieldIsEmpty(session: Parameters<typeof callOnElement>[0], backendNodeId: number): Promise<boolean> {
  const v = await readFieldValue(session, backendNodeId)
  return v !== undefined && v.trim() === ''
}
