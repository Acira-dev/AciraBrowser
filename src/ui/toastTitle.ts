// SPDX-License-Identifier: AGPL-3.0-only
/** REVIEW H33: a page's or a thing's name inside a toast's sentence. A toast may cut nothing but this name: the words that say what happened, and the Undo beside them, always show whole.
 *  The name is shortened here, on a whole character, with an ellipsis, so the sentence built around it fits one toast line (420 px) at the toast's 13 px. */
export const TOAST_TITLE_MAX = 24;
export function toastTitle(title: string | undefined | null, max = TOAST_TITLE_MAX): string {
  const chars = [...String(title ?? '').replace(/\s+/g, ' ').trim()];
  return chars.length > max ? chars.slice(0, max - 1).join('').trimEnd() + '…' : chars.join('');
}
