import { useState } from 'react';
import type { Settings } from '../../../runtime/types';

type Mode = Settings['appearance'];

/**
 * The colour editor's Light / Dark / Auto (founder, 18 Dec: "the up one is only for testing inside this small bar, the down is the official one"): it only
 * changes what the editor shows, never Acira's own appearance (Settings' "Light or dark" row under the editor, and the top bar's Appearance pop-up, set that).
 * It starts at the real mode and follows it whenever that changes; it lives in the editor alone, so leaving Settings forgets it, and nothing of it is saved.
 */
export function usePreviewMode(real: Mode): [Mode, (mode: Mode) => void] {
  const [shown, setShown] = useState(real), [seen, setSeen] = useState(real);
  // the real mode changed (the row below, the pop-up, another window, the system at sunset with Auto): the preview takes it, in this same render
  if (seen !== real) { setSeen(real); setShown(real); }
  return [seen === real ? shown : real, setShown];
}

/** The mode the editor's own pictures wear (the frame bar's stops, the picker's piece of Acira): the previewed one; Auto, which the preview shows as both
 *  halves, takes the window's own. */
export const previewDark = (mode: Mode, appDark: boolean): boolean => (mode === 'dark' ? true : mode === 'light' ? false : appDark);
