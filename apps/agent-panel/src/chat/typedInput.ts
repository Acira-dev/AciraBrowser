// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (17 Dec 2026): ONE reading of "the person typed this edit", for the composer and the plan card's edit field. The input kinds of the person's own keyboard, input method and dictation;
// a paste, a drop, an undo / redo, a replace command (spell check is off in the panel: a replacement comes from a text service) and an edit with no kind are not typing. One edit may add at most its
// own input data, and at most TYPED_MAX_INSERT characters (a tool that types the clipboard as one insert, an input method that commits a copied text).
export const TYPED_INPUT = /^(?:insertText|insertLineBreak|insertParagraph|insertCompositionText|insertFromComposition|delete[A-Za-z]*)$/
export const TYPED_MAX_INSERT = 200

/** Was this one edit (from `before` to `next`, with the browser's input event) the person typing? */
export function typedEdit(before: string, next: string, ev: { inputType?: string; data?: string | null } | undefined): boolean {
  const kind = ev?.inputType ?? ''
  if (!TYPED_INPUT.test(kind)) return false
  const room = (ev?.data?.length ?? 0) + (kind === 'insertLineBreak' || kind === 'insertParagraph' ? 1 : 0) // what this one edit may add
  return next.length - before.length <= Math.min(room, TYPED_MAX_INSERT)
}
