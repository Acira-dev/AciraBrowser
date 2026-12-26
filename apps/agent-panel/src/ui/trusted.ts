// SPDX-License-Identifier: AGPL-3.0-only
// A control that changes what Acira may do (Apply on a rule-change card, Save on the Rules sheet, the Allow choice of a row) acts only on a REAL user input event: the browser marks a click or a key
// press the person made `isTrusted`, and an event made by a script (page code, an injected `dispatchEvent`, `element.click()` from a test harness) is not. A synthetic event does nothing: no change is
// staged, nothing is sent. The main process re-checks the sender of `plan.apply` / `card.apply` / `card.edit` / `rules.upsert` itself (SEC-1); this is the panel's own half.
//
// React hands the native event to its synthetic one as `nativeEvent`; both carry `isTrusted`.
export interface InputLike {
  isTrusted?: boolean
  nativeEvent?: { isTrusted?: boolean }
}

/** True only for an event the person made. A missing event, a synthetic one, or one that cannot say, is not. */
export function realInput(event: InputLike | undefined | null): boolean {
  if (!event) return false
  return (event.nativeEvent?.isTrusted ?? event.isTrusted) === true
}
